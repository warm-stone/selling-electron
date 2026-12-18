import type { ScannerCase } from '../types/domain'

/**
 * 扫码枪输入大小写转换（纯函数，主/渲染两侧可复用、可单测）。
 *
 * 仅在扫码枪命中路径上调用：手动输入与既有数据均不经过本函数。
 * - 'upper' / 'lower'：对字母做大小写转换（数字、符号、中文原样）；
 * - 'none'：原样返回。
 */
export function applyScannerCase(code: string, mode: ScannerCase): string {
  if (mode === 'upper') return code.toUpperCase()
  if (mode === 'lower') return code.toLowerCase()
  return code
}
