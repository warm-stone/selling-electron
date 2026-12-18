import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import Database from 'better-sqlite3'
import { closeApp, launchApp, waitForRoute, type LaunchedApp } from './helpers'

/**
 * 扫码枪强制输入大小写 E2E。
 *
 * 覆盖：
 *  1. 设置页「强制输入」选择大写 → settings 表落库 + 重新进入回显
 *  2. 收银台扫码枪输出小写 → 桥按大写字面命中大写商品条码
 *  3. SN 扫码同样按大写命中台账（商品条码 + SN 均生效）
 *  4. 商品建档条码框扫码 → 字段回填转换后的码（仅扫码枪输入路径）
 */

const PRODUCT_BARCODE = 'ABC123'
const PRODUCT_NAME = '扫码大写测试商品'
const SN_PRODUCT_BARCODE = '6907777777777'
const SN_PRODUCT_NAME = '扫码SN测试商品'
const SN_CODE = 'SNCASE1'

/** 扫码枪注入（与 pos.spec / sn-products.spec 同款：keyDown 连发 + Enter） */
async function scanBarcode(electronApp: ElectronApplication, code: string): Promise<void> {
  await electronApp.evaluate(
    async (electron, { code: barcode }) => {
      const win = electron.BrowserWindow.getAllWindows()[0]
      const wc = win?.webContents
      if (!wc) throw new Error('E2E: 未找到主窗口')
      for (const ch of barcode) {
        const isUpper = ch !== ch.toLowerCase()
        wc.sendInputEvent({
          type: 'keyDown',
          keyCode: ch.toLowerCase(),
          ...(isUpper ? { modifiers: ['shift'] } : {})
        })
        await new Promise((r) => setTimeout(r, 10))
      }
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
    },
    { code }
  )
}

/** 直接切 hash 路由（本用例不覆盖菜单导航；规避无头环境侧栏视口差异） */
async function gotoRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((hash) => {
    window.location.hash = hash
  }, `#${route}`)
  await waitForRoute(page, route)
}

test.describe.serial('扫码枪强制输入大小写', () => {
  let app: LaunchedApp

  test.beforeAll(async () => {
    app = await launchApp()
    // 固定视口（与 BrowserWindow 1280x800 一致；无头环境亦可用）
    await app.page.setViewportSize({ width: 1280, height: 800 })
    await waitForRoute(app.page, '/pos')

    const db = new Database(app.dbPath)
    try {
      db.prepare(
        'INSERT INTO products (barcode, name, default_price_cents, stock, tracking) VALUES (?, ?, ?, ?, ?)'
      ).run(PRODUCT_BARCODE, PRODUCT_NAME, 100, 10, 'quantity')
      const snProductId = db
        .prepare(
          'INSERT INTO products (barcode, name, default_price_cents, stock, tracking) VALUES (?, ?, ?, ?, ?)'
        )
        .run(SN_PRODUCT_BARCODE, SN_PRODUCT_NAME, 200, 1, 'sn').lastInsertRowid
      db.prepare(
        'INSERT INTO product_sns (product_id, sn, status) VALUES (?, ?, ?)'
      ).run(snProductId, SN_CODE, 'in_stock')
    } finally {
      db.close()
    }
  })

  test.afterAll(async () => {
    if (app) await closeApp(app)
  })

  function readSetting(key: string): string | null {
    const db = new Database(app.dbPath, { readonly: true })
    try {
      const row = db
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get(key) as { value: string } | undefined
      return row ? row.value : null
    } finally {
      db.close()
    }
  }

  test('设置页选择“大写”并保存：DB 落库 + 重新进入回显', async () => {
    const { page } = app
    await gotoRoute(page, '/settings')

    await page.getByTestId('scanner-case-upper').click()
    await page.getByTestId('save-scanner-btn').click()
    await expect(page.locator('.el-message--success', { hasText: '扫码设置已保存' })).toBeVisible()
    expect(readSetting('scanner_case')).toBe('upper')

    await gotoRoute(page, '/pos')
    await gotoRoute(page, '/settings')
    await expect(
      page.getByTestId('scanner-case-upper').locator('input[type="radio"]')
    ).toBeChecked()
  })

  test('收银扫码：小写输出按大写命中商品条码与 SN', async () => {
    const { page } = app
    await gotoRoute(page, '/pos')

    // 商品条码：DB 存 ABC123，扫码枪输出 abc123 → 桥转大写后命中
    await scanBarcode(app.electronApp, PRODUCT_BARCODE.toLowerCase())
    await expect(page.locator('.cart-row').filter({ hasText: PRODUCT_NAME })).toHaveCount(1)

    // SN：DB 存 SNCASE1，扫码枪输出 sncase1 → 桥转大写后 findSn 命中
    await page.locator('.cart-clear-btn').click()
    await scanBarcode(app.electronApp, SN_CODE.toLowerCase())
    const snRow = page.locator('.cart-row').filter({ hasText: SN_PRODUCT_NAME })
    await expect(snRow).toHaveCount(1)
    await expect(snRow).toContainText(`SN：${SN_CODE}`)
  })

  test('商品建档：条码框聚焦扫码 → 字段按大写回填（仅扫码枪输入）', async () => {
    const { page } = app
    await gotoRoute(page, '/products')
    await page.getByRole('button', { name: '新增商品' }).click()
    const dialog = page.locator('.el-dialog')
    await expect(dialog).toBeVisible()

    const barcodeInput = page.getByTestId('product-barcode-input')
    await barcodeInput.click()
    await scanBarcode(app.electronApp, 'xyz789')
    await expect(barcodeInput).toHaveValue('XYZ789')

    await dialog.getByRole('button', { name: '取消' }).click()
  })
})
