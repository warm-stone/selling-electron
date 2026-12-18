import { describe, it, expect, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { attachScannerBridge } from '../../../src/main/scanner/scanner-bridge'

/**
 * scanner-bridge 薄壳接线测试：只验证三件事——
 * keyDown 透传、命中后 onBarcode 回调 + webContents.send('scanner:barcode')。
 * 检测逻辑（时间戳/阈值/IME）已在 barcode-detector.test.ts 覆盖。
 * 用 fake webContents 整体 mock（bridge 可整体 mock 的设计目标）。
 */

interface FakeInput {
  type: string
  key: string
  isComposing?: boolean
}

type BeforeInputHandler = (event: unknown, input: FakeInput) => void

function createFakeWindow(): {
  win: BrowserWindow
  emit: (input: FakeInput) => void
  sent: Array<{ channel: string; args: unknown[] }>
} {
  const handlers: BeforeInputHandler[] = []
  const sent: Array<{ channel: string; args: unknown[] }> = []
  const webContents = {
    on: (_channel: string, handler: BeforeInputHandler) => {
      handlers.push(handler)
    },
    send: (channel: string, ...args: unknown[]) => {
      sent.push({ channel, args })
    }
  }
  return {
    win: { webContents } as unknown as BrowserWindow,
    emit: (input: FakeInput) => {
      handlers.forEach((h) => h({}, input))
    },
    sent
  }
}

function burst(emit: (input: FakeInput) => void, code: string): void {
  for (const ch of code) emit({ type: 'keyDown', key: ch })
  emit({ type: 'keyDown', key: 'Enter' })
}

describe('attachScannerBridge 薄壳', () => {
  it('快速连发 + Enter → onBarcode 回调一次 + webContents.send(scanner:barcode)', () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    attachScannerBridge(win, onBarcode)

    burst(emit, '6901234567890')

    expect(onBarcode).toHaveBeenCalledTimes(1)
    expect(onBarcode).toHaveBeenCalledWith('6901234567890')
    expect(sent).toEqual([{ channel: 'scanner:barcode', args: ['6901234567890'] }])
  })

  it("type!=='keyDown' 的事件不进入检测器", () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    attachScannerBridge(win, onBarcode)

    // 连发字符与 Enter 均以 keyUp 到达 → 完全忽略
    for (const ch of '6901234567890') emit({ type: 'keyUp', key: ch })
    emit({ type: 'keyUp', key: 'Enter' })

    expect(onBarcode).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('isComposing 输入被透传给检测器并忽略', () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    attachScannerBridge(win, onBarcode)

    for (const ch of '6901234567890') emit({ type: 'keyDown', key: ch, isComposing: true })
    emit({ type: 'keyDown', key: 'Enter', isComposing: true })

    expect(onBarcode).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('强制大写：回调与 IPC 推送均为转换后的码', () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    attachScannerBridge(win, onBarcode, () => 'upper')

    burst(emit, 'abcde')

    expect(onBarcode).toHaveBeenCalledWith('ABCDE')
    expect(sent).toEqual([{ channel: 'scanner:barcode', args: ['ABCDE'] }])
  })

  it('强制小写：回调与 IPC 推送均为转换后的码', () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    attachScannerBridge(win, onBarcode, () => 'lower')

    burst(emit, 'AbCdE')

    expect(onBarcode).toHaveBeenCalledWith('abcde')
    expect(sent).toEqual([{ channel: 'scanner:barcode', args: ['abcde'] }])
  })

  it('每次扫码实时读取模式：设置修改后下一次扫码即生效（无需重启）', () => {
    const { win, emit, sent } = createFakeWindow()
    const onBarcode = vi.fn()
    let mode: 'none' | 'upper' | 'lower' = 'none'
    attachScannerBridge(win, onBarcode, () => mode)

    burst(emit, 'abcde')
    mode = 'upper'
    burst(emit, 'abcde')
    mode = 'lower'
    burst(emit, 'AbCdE')

    expect(onBarcode.mock.calls.map((c) => c[0])).toEqual(['abcde', 'ABCDE', 'abcde'])
    expect(sent.map((s) => s.args[0])).toEqual(['abcde', 'ABCDE', 'abcde'])
  })
})
