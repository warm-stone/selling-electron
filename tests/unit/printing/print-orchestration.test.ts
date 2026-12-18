import { describe, expect, it, vi } from 'vitest'
// omo 复核 #1 配套：print.service 的 logo 缺失诊断已从 console.warn 换 logWarn
// （落盘取证），本文件 mock logger 以断言调用且不写真实日志
vi.mock('../../../src/main/common/logger', () => ({
  initLogger: vi.fn(),
  getLogFilePath: vi.fn(() => null),
  logError: vi.fn(),
  logWarn: vi.fn()
}))
import { logWarn } from '../../../src/main/common/logger'
import {
  appSettingsToPrintSettings,
  collectSectionLogoIds,
  createPrintOrchestrator,
  parseTemplateRow,
  pngBufferToDataUrl,
  PrintQueue,
  withVoidedMark,
  type PrintOrchestratorDeps
} from '../../../src/main/printing/print.service'
import type { PrintChannel } from '../../../src/main/printing/channels/print-channel'
import { DEFAULT_TEMPLATES } from '../../../src/shared/receipt/default-template'
import type { ReceiptTemplate } from '../../../src/shared/receipt/template-schema'
import { encodeGbk } from '../../../src/main/printing/escpos/gb2312-encoder'
import type { AppSettings, PrintTemplate, SaleDetail } from '../../../src/shared/types'

/**
 * 打印编排单测（DI 注入 mock 数据/通道，**不走真打印机**）：
 *  - buildReceiptPayload 组装（vars formatMoney 元显示 + items display-ready + 同源模板
 *    + 多 Logo logoBuffers 收集/缺 logo warn）
 *  - voided 单 footer 前追加「=== 已作废 ===」段落（D19，预览/打印同源）
 *  - printSale：生成字节（1b40 开头 / FS & 汉字模式 / GBK 店名 / 1d564200 全切结尾）传入串行队列
 *  - 连续 printSale 严格串行（队列不交叠）；坏 config_json 回落内置默认模板
 */

// ─────────────────────────── 固定样例数据 ───────────────────────────

const SALE: SaleDetail = {
  id: 7,
  sale_no: '20261101-0003',
  total_cents: 1050,
  item_count: 3,
  status: 'completed',
  voided_at: null,
  created_at: '2026-11-01 12:30:05',
  items: [
    {
      id: 1,
      sale_id: 7,
      product_id: 1,
      product_name: '可口可乐 330ml',
      barcode: '6901234567890',
      quantity: 2,
      unit_price_cents: 350,
      subtotal_cents: 700,
      sn: null
    },
    {
      id: 2,
      sale_id: 7,
      product_id: null,
      product_name: '早餐面包（已断链快照）',
      barcode: null,
      quantity: 1,
      unit_price_cents: 350,
      subtotal_cents: 350,
      sn: null
    }
  ],
  /** T2 契约：旧单无 sale_extras 行 → extras 整体 null */
  extras: null
}

const VOIDED_SALE: SaleDetail = { ...SALE, status: 'voided', voided_at: '2026-11-01 13:00:00' }

const SETTINGS: AppSettings = {
  shop_name: '测试便利店',
  shop_phone: '13800000000',
  receipt_note: '谢谢惠顾，欢迎再次光临',
  printer_channel: 'tcp',
  printer_name: null,
  tcp_host: '127.0.0.1',
  tcp_port: 19910,
  com_port: null,
  auto_cut: true,
  scanner_case: 'none'
}

const TEMPLATE_ROW: PrintTemplate = {
  id: 1,
  name: '默认小票（80mm）',
  paper_width: '80mm',
  config_json: JSON.stringify(DEFAULT_TEMPLATES['80mm']),
  is_default: true,
  created_at: '2026-11-01 00:00:00',
  updated_at: '2026-11-01 00:00:00'
}

/** 捕获型 mock 通道：记录每次 send 的字节（测试断言字节传入队列） */
function captureChannel(): { channel: PrintChannel; sent: Uint8Array[] } {
  const sent: Uint8Array[] = []
  return {
    sent,
    channel: {
      name: 'tcp',
      send: async (bytes: Uint8Array) => {
        sent.push(new Uint8Array(bytes))
      }
    }
  }
}

/** 默认依赖（可局部覆盖）：mock repo 数据 + 捕获通道 */
function makeDeps(
  overrides: Partial<PrintOrchestratorDeps> = {}
): { deps: PrintOrchestratorDeps; sent: Uint8Array[] } {
  const { channel, sent } = captureChannel()
  const deps: PrintOrchestratorDeps = {
    getSaleDetail: vi.fn(() => SALE),
    getDefaultTemplate: vi.fn(() => TEMPLATE_ROW),
    getSettings: vi.fn(() => SETTINGS),
    readLogoById: vi.fn(async () => null),
    createChannel: vi.fn(() => channel),
    ...overrides
  }
  return { deps, sent }
}

// ─────────────────────────── 纯函数 ───────────────────────────

describe('appSettingsToPrintSettings（T7 getChannel 参数归一）', () => {
  it('可空字段 null → ""/undefined；通道与端口透传', () => {
    expect(
      appSettingsToPrintSettings({
        ...SETTINGS,
        printer_name: null,
        tcp_host: null,
        tcp_port: null,
        com_port: null
      })
    ).toEqual({
      printer_channel: 'tcp',
      printer_name: '',
      tcp_host: '',
      tcp_port: undefined,
      com_port: undefined,
      driver_dpi: null,
      driver_use_default_page_size: false
    })
  })
})

describe('parseTemplateRow（config_json 解析 + 坏配置兜底）', () => {
  it('合法 config_json round-trip 返回解析模板', () => {
    expect(parseTemplateRow(TEMPLATE_ROW)).toEqual(DEFAULT_TEMPLATES['80mm'])
  })

  it('脏 JSON / 残缺结构 → 按行声明纸宽回落内置默认模板（预览/打印不崩溃）', () => {
    const badJson: PrintTemplate = { ...TEMPLATE_ROW, config_json: '{oops' }
    expect(parseTemplateRow(badJson)).toEqual(DEFAULT_TEMPLATES['80mm'])

    // T2 seed fixture 形态：仅 { paperWidth, cutPaper }（残缺结构）→ 回落
    const partial: PrintTemplate = {
      ...TEMPLATE_ROW,
      paper_width: '58mm',
      config_json: JSON.stringify({ paperWidth: '58mm', cutPaper: true })
    }
    expect(parseTemplateRow(partial)).toEqual(DEFAULT_TEMPLATES['58mm'])
  })
})

describe('withVoidedMark（D19 作废标记段落）', () => {
  it('footer 前插入「=== 已作废 ===」（倍高居中加粗），原 footer 顺延，原模板不可变', () => {
    const marked = withVoidedMark(DEFAULT_TEMPLATES['80mm'])
    expect(marked.footer[0]).toEqual({
      type: 'text',
      content: '=== 已作废 ===',
      align: 'center',
      size: 'doubleHeight',
      bold: true
    })
    expect(marked.footer.slice(1)).toEqual(DEFAULT_TEMPLATES['80mm'].footer)
    // 原模板不可变（未混入作废段落）
    expect(DEFAULT_TEMPLATES['80mm'].footer).toHaveLength(2)
    expect(DEFAULT_TEMPLATES['80mm'].footer.some((s) => s.content === '=== 已作废 ===')).toBe(false)
  })
})

describe('pngBufferToDataUrl', () => {
  it('PNG Buffer → image/png dataURL（前缀 + base64 载荷）', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const url = pngBufferToDataUrl(png)
    expect(url).toBe(`data:image/png;base64,${png.toString('base64')}`)
  })
})

describe('collectSectionLogoIds（image 段落 logoId 收集）', () => {
  it('header/footer 中 image+logoId 段落的 id 去重升序；text/divider/无 logoId 的 image 不算', () => {
    const template: ReceiptTemplate = {
      ...DEFAULT_TEMPLATES['80mm'],
      header: [
        { type: 'image', logoId: 9 },
        { type: 'text', content: '店名' },
        { type: 'image' }
      ],
      footer: [
        { type: 'divider' },
        { type: 'image', logoId: 3 },
        { type: 'image', logoId: 9 }
      ]
    }
    expect(collectSectionLogoIds(template)).toEqual([3, 9])
    expect(collectSectionLogoIds(DEFAULT_TEMPLATES['80mm'])).toEqual([])
  })
})

// ─────────────────────────── 组装（G7 同源核心） ───────────────────────────

describe('buildReceiptPayload（vars + items display-ready 组装）', () => {
  it('vars：shopName/shopPhone/receiptNote 来自 settings；total/itemCount formatMoney 元显示；datetime 本地透传', async () => {
    const { deps } = makeDeps()
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.vars).toMatchObject({
      shopName: '测试便利店',
      shopPhone: '13800000000',
      receiptNote: '谢谢惠顾，欢迎再次光临',
      saleNo: '20261101-0003',
      datetime: '2026-11-01 12:30:05',
      total: '10.50',
      itemCount: '3'
    })
  })

  it('data.items：数量/单价/小计 display-ready + sn 快照透传（display-ready，buildItemLines/buildSnLines 直接输入）', async () => {
    const { deps } = makeDeps()
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.data.items).toEqual([
      { name: '可口可乐 330ml', quantity: '2', unitPrice: '3.50', subtotal: '7.00', sn: null },
      { name: '早餐面包（已断链快照）', quantity: '1', unitPrice: '3.50', subtotal: '3.50', sn: null }
    ])
  })

  it('data.items 透传 SN 快照：sn 非空行带原值（预览/打印共用本数据源渲染副行——D-SN12）', async () => {
    const snSale: SaleDetail = {
      ...SALE,
      items: [{ ...SALE.items[0]!, sn: 'SN861001AB12345' }, SALE.items[1]!]
    }
    const { deps } = makeDeps({ getSaleDetail: vi.fn(() => snSale) })
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.data.items[0]).toMatchObject({ sn: 'SN861001AB12345' })
    expect(payload.data.items[1]).toMatchObject({ sn: null })
    // previewSale 同源携带（printing:preview → ReceiptPreview 渲染 SN 副行的数据链）
    const preview = await createPrintOrchestrator(deps).previewSale(7)
    expect(preview.data.items[0]).toMatchObject({ sn: 'SN861001AB12345' })
  })

  it('模板行 config_json 解析为 ReceiptTemplate；completed 单 footer 无作废段落', async () => {
    const { deps } = makeDeps()
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.template).toEqual(DEFAULT_TEMPLATES['80mm'])
    expect(payload.template.footer.some((s) => s.content === '=== 已作废 ===')).toBe(false)
  })

  it('模板无 image 段落引用 → 不读 Logo 文件（readLogoById 零调用），logoBuffers 为空 Map', async () => {
    const readLogoById = vi.fn(async () => Buffer.from('png'))
    const { deps } = makeDeps({ readLogoById })
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.logoBuffers.size).toBe(0)
    expect(readLogoById).not.toHaveBeenCalled()
  })

  it('模板含 image+logoId 段落 → 逐 id 读取进 logoBuffers（多 Logo 收集，去重不重复读）', async () => {
    const pngA = Buffer.from('png-a')
    const pngB = Buffer.from('png-b')
    const template: ReceiptTemplate = {
      ...DEFAULT_TEMPLATES['80mm'],
      header: [{ type: 'image', logoId: 5 }, ...DEFAULT_TEMPLATES['80mm'].header],
      footer: [...DEFAULT_TEMPLATES['80mm'].footer, { type: 'image', logoId: 5 }, { type: 'image', logoId: 8 }]
    }
    const readLogoById = vi.fn(async (id: number) => (id === 5 ? pngA : pngB))
    const { deps } = makeDeps({
      getDefaultTemplate: vi.fn(() => ({
        ...TEMPLATE_ROW,
        config_json: JSON.stringify(template)
      })),
      readLogoById
    })
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.logoBuffers.get(5)).toBe(pngA)
    expect(payload.logoBuffers.get(8)).toBe(pngB)
    expect(payload.logoBuffers.size).toBe(2)
    // 重复引用的 id 只读一次
    expect(readLogoById).toHaveBeenCalledTimes(2)
  })

  it('logo 读不到（行/文件缺失）→ logWarn 诊断且不进 logoBuffers，不影响组装', async () => {
    vi.mocked(logWarn).mockClear()
    {
      const template: ReceiptTemplate = {
        ...DEFAULT_TEMPLATES['80mm'],
        header: [{ type: 'image', logoId: 42 }, ...DEFAULT_TEMPLATES['80mm'].header]
      }
      const { deps } = makeDeps({
        getDefaultTemplate: vi.fn(() => ({
          ...TEMPLATE_ROW,
          config_json: JSON.stringify(template)
        })),
        readLogoById: vi.fn(async () => null)
      })
      const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

      expect(payload.logoBuffers.size).toBe(0)
      expect(logWarn).toHaveBeenCalledWith('print', '模板引用 logoId=42 但文件不可读，已跳过')
      expect(payload.vars.shopName).toBe('测试便利店')
    }
  })

  it('未找到销售单 → 抛可诊断错误（id 回显）', async () => {
    const { deps } = makeDeps({ getSaleDetail: vi.fn(() => undefined) })
    await expect(createPrintOrchestrator(deps).buildReceiptPayload(999)).rejects.toThrow(
      /未找到销售单.*999/
    )
  })
})

describe('buildReceiptPayload voided 单（D19：预览与打印同源加印作废标记）', () => {
  it('footer[0] 为「=== 已作废 ===」倍高居中段落，其余 footer 顺延', async () => {
    const { deps } = makeDeps({ getSaleDetail: vi.fn(() => VOIDED_SALE) })
    const payload = await createPrintOrchestrator(deps).buildReceiptPayload(7)

    expect(payload.sale.status).toBe('voided')
    expect(payload.template.footer[0]).toEqual({
      type: 'text',
      content: '=== 已作废 ===',
      align: 'center',
      size: 'doubleHeight',
      bold: true
    })
    expect(payload.template.footer.slice(1)).toEqual(DEFAULT_TEMPLATES['80mm'].footer)
  })
})

describe('previewSale（printing:preview 载荷）', () => {
  it('与 buildReceiptPayload 同源：template/sale/data/vars 一致 + logoUrls 为空对象（无 Logo）', async () => {
    const { deps } = makeDeps()
    const orchestrator = createPrintOrchestrator(deps)
    const payload = await orchestrator.buildReceiptPayload(7)
    const preview = await orchestrator.previewSale(7)

    expect(preview.template).toEqual(payload.template)
    expect(preview.sale).toEqual(payload.sale)
    expect(preview.data).toEqual(payload.data)
    expect(preview.vars).toEqual(payload.vars)
    expect(preview.logoUrls).toEqual({})
  })

  it('模板含 image+logoId 段落 + Logo 文件存在 → logoBuffers 转 logoUrls 集合（Buffer 不跨 IPC）', async () => {
    const pngA = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const pngB = Buffer.from([0x00, 0x01])
    const templateWithLogos: ReceiptTemplate = {
      ...DEFAULT_TEMPLATES['80mm'],
      header: [{ type: 'image', logoId: 5 }, ...DEFAULT_TEMPLATES['80mm'].header],
      footer: [...DEFAULT_TEMPLATES['80mm'].footer, { type: 'image', logoId: 8 }]
    }
    const { deps } = makeDeps({
      getDefaultTemplate: vi.fn(() => ({
        ...TEMPLATE_ROW,
        config_json: JSON.stringify(templateWithLogos)
      })),
      readLogoById: vi.fn(async (id: number) => (id === 5 ? pngA : pngB))
    })
    const preview = await createPrintOrchestrator(deps).previewSale(7)

    expect(preview.logoUrls).toEqual({
      5: pngBufferToDataUrl(pngA),
      8: pngBufferToDataUrl(pngB)
    })
    expect(preview.logoUrls[5]).toMatch(/^data:image\/png;base64,/)
  })
})

// ─────────────────────────── 打印（字节 → 串行队列） ───────────────────────────

describe('printSale（生成字节 → enqueuePrintJob）', () => {
  it('字节以 1b40 1b520f 1c26 开头（init + 中文页 + 汉字模式），含 GBK 店名与明细行，以 1d564200 全切结尾', async () => {
    const { deps, sent } = makeDeps()
    await createPrintOrchestrator(deps).printSale(7)

    expect(sent).toHaveLength(1)
    const hex = Buffer.from(sent[0]!).toString('hex')
    expect(hex.startsWith('1b401b520f1c26')).toBe(true)
    // GBK 店名与明细行（组装数据真实进入字节——同源证据）
    expect(hex).toContain(encodeGbk('测试便利店').toString('hex'))
    expect(hex).toContain(encodeGbk('可口可乐 330ml').toString('hex'))
    expect(hex.endsWith('1d564200')).toBe(true) // 默认模板 cutPaper=true
    expect(sent[0]!.length).toBeGreaterThan(200)
  })

  it('通道按当前设置解析（createChannel 收到 tcp/host/port 归一值）', async () => {
    const createChannel = vi.fn(() => captureChannel().channel)
    const { deps } = makeDeps({ createChannel })
    await createPrintOrchestrator(deps).printSale(7)

    expect(createChannel).toHaveBeenCalledWith({
      printer_channel: 'tcp',
      printer_name: '',
      tcp_host: '127.0.0.1',
      tcp_port: 19910,
      com_port: undefined,
      driver_dpi: null,
      driver_use_default_page_size: false
    })
  })

  it('voided 单打印：字节含「=== 已作废 ===」GBK 段（D19 打印侧）', async () => {
    const { deps, sent } = makeDeps({ getSaleDetail: vi.fn(() => VOIDED_SALE) })
    await createPrintOrchestrator(deps).printSale(7)

    const hex = Buffer.from(sent[0]!).toString('hex')
    expect(hex).toContain(encodeGbk('=== 已作废 ===').toString('hex'))
  })

  it('发送失败向上抛（G3：入队错误交 ipc 层转 ok:false——不影响已落库销售）', async () => {
    const failing: PrintChannel = {
      name: 'tcp',
      send: async () => {
        throw new Error('ECONNREFUSED')
      }
    }
    const { deps } = makeDeps({ createChannel: vi.fn(() => failing) })

    await expect(createPrintOrchestrator(deps).printSale(7)).rejects.toThrow(/已自动重试 1 次/)
  })

  it('连续 printSale 严格串行：job2 的 send 在 job1 完成后才开始（队列不交叠）', async () => {
    const events: string[] = []
    let releaseFirst: (() => void) | undefined
    const gated: PrintChannel = {
      name: 'tcp',
      send: async () => {
        const n = events.filter((e) => e.startsWith('start')).length
        events.push(`start:${n}`)
        if (n === 0) await new Promise<void>((r) => (releaseFirst = r))
        events.push(`end:${n}`)
      }
    }
    const { deps } = makeDeps({ createChannel: vi.fn(() => gated) })
    const orchestrator = createPrintOrchestrator(deps)

    const job1 = orchestrator.printSale(7)
    const job2 = orchestrator.printSale(7)
    // omo 复核 #2：固定 sleep 改 vi.waitFor——waitFor 通过（events 恰为
    // ['start:0']）即同时证明 job1 已启动且 job2 还在等（串行）
    await vi.waitFor(() => expect(events).toEqual(['start:0']))

    releaseFirst?.()
    await job1
    await job2
    expect(events).toEqual(['start:0', 'end:0', 'start:1', 'end:1'])
  })
})

describe('printSale driver 通道（HTML 即字节——云热敏机驱动渲染兜底）', () => {
  /** 1×1 透明 PNG（logo img 断言用——同 settings.ipc.test 夹具） */
  const PNG_1PX_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

  it('设置通道为 driver → 入队字节为收据 HTML（doctype + data-paper-width + UTF-8 店名 + logo img），非 ESC/POS 前缀', async () => {
    const png = Buffer.from(PNG_1PX_BASE64, 'base64')
    const templateWithLogo: ReceiptTemplate = {
      ...DEFAULT_TEMPLATES['80mm'],
      header: [{ type: 'image', logoId: 5 }, ...DEFAULT_TEMPLATES['80mm'].header]
    }
    const driverSettings: AppSettings = {
      ...SETTINGS,
      printer_channel: 'driver',
      printer_name: '前台驱动打印机'
    }
    const { channel, sent } = captureChannel()
    const createChannel = vi.fn(() => channel)
    const { deps } = makeDeps({
      getSettings: vi.fn(() => driverSettings),
      getDefaultTemplate: vi.fn(() => ({
        ...TEMPLATE_ROW,
        config_json: JSON.stringify(templateWithLogo)
      })),
      readLogoById: vi.fn(async () => png),
      createChannel
    })

    await createPrintOrchestrator(deps).printSale(7)

    // 通道按 driver + printer_name 归一解析
    expect(createChannel).toHaveBeenCalledWith({
      printer_channel: 'driver',
      printer_name: '前台驱动打印机',
      tcp_host: '127.0.0.1',
      tcp_port: 19910,
      com_port: undefined,
      driver_dpi: null,
      driver_use_default_page_size: false
    })

    // 入队载荷 = HTML 文档的 UTF-8 编码（HTML 即字节——队列/重试语义不变）
    expect(sent).toHaveLength(1)
    const html = Buffer.from(sent[0]!).toString('utf8')
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true)
    expect(html).toContain('<body data-paper-width="80mm" data-page-width-microns="72000">')
    // UTF-8 店名原样进入（driver 渲染不做 GBK 降级——驱动光栅化兼容 Unicode）
    expect(html).toContain('测试便利店')
    expect(html).toContain('可口可乐 330ml')
    expect(html).toContain(`data:image/png;base64,${PNG_1PX_BASE64}`)
    // 非 ESC/POS 载荷（对照：spooler/tcp/serial 通道以 1b40 初始化开头）
    expect(Buffer.from(sent[0]!).toString('hex').startsWith('1b40')).toBe(false)
  })

  it('driver 通道发送失败同样走「已自动重试 1 次」队列语义（G3 通道无关）', async () => {
    const driverSettings: AppSettings = {
      ...SETTINGS,
      printer_channel: 'driver',
      printer_name: '前台驱动打印机'
    }
    const send = vi.fn(async () => {
      throw new Error('driver channel 驱动打印失败（打印机：前台驱动打印机）：打印机不存在')
    })
    const { deps } = makeDeps({
      getSettings: vi.fn(() => driverSettings),
      createChannel: vi.fn(() => ({ name: 'driver' as const, send }))
    })

    await expect(createPrintOrchestrator(deps).printSale(7)).rejects.toThrow(/已自动重试 1 次/)
    expect(send).toHaveBeenCalledTimes(2) // 首发 + 重试各一次（同一 HTML 字节）
  })
})

// ─────────────────── P1-1：共享队列注入（printing.ipc 装配形态） ───────────────────

describe('createPrintOrchestrator deps.queue（P1-1 共享队列注入）', () => {
  it('printSale 经注入队列 enqueue，且显式传 per-job 通道（注入实例无默认通道也能打印）', async () => {
    const { deps, sent } = makeDeps()
    const sharedQueue = new PrintQueue() // 无默认通道——编排器必须显式传 settingsBoundChannel
    const enqueueSpy = vi.spyOn(sharedQueue, 'enqueuePrintJob')
    const orchestrator = createPrintOrchestrator({ ...deps, queue: sharedQueue })

    await orchestrator.printSale(7)

    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    expect(enqueueSpy.mock.calls[0]![1]).toBeDefined() // per-job 通道已传（否则无默认通道会 reject）
    expect(sent).toHaveLength(1) // 字节仍命中按当前设置解析的通道
    expect(orchestrator.isBusy()).toBe(false)
  })

  it('busy 门禁可见性：共享队列上直接入队的任务（testPrint/探针路径）→ orchestrator.isBusy() 为 true', async () => {
    let releaseSend!: () => void
    const gate = new Promise<void>((r) => {
      releaseSend = r
    })
    const { deps } = makeDeps()
    const sharedQueue = new PrintQueue({ name: 'spooler', send: () => gate })
    const orchestrator = createPrintOrchestrator({ ...deps, queue: sharedQueue })

    expect(orchestrator.isBusy()).toBe(false)
    // 模拟 testPrint 的调用形态：不经编排器、直接向共享队列入队
    const job = sharedQueue.enqueuePrintJob(new Uint8Array([0x1b]))
    expect(orchestrator.isBusy()).toBe(true) // 诊断 busy 门禁据此挡 L1 修复/repair

    releaseSend()
    await job
    await Promise.resolve()
    expect(orchestrator.isBusy()).toBe(false)
  })

  it('不注入 queue 时编排器自建队列（既有装配/单测兼容，行为不变）', async () => {
    const { deps, sent } = makeDeps()
    await createPrintOrchestrator(deps).printSale(7)
    expect(sent).toHaveLength(1)
  })
})
