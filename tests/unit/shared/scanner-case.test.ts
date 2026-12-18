import { describe, expect, it } from 'vitest'
import { applyScannerCase } from '../../../src/shared/utils/scanner-case'

describe('applyScannerCase（扫码枪输入大小写转换纯函数）', () => {
  it("'upper'：字母转大写，数字/符号不变", () => {
    expect(applyScannerCase('ab-12Cd', 'upper')).toBe('AB-12CD')
  })

  it("'lower'：字母转小写，数字/符号不变", () => {
    expect(applyScannerCase('AB-12Cd', 'lower')).toBe('ab-12cd')
  })

  it("'none'：原样返回", () => {
    expect(applyScannerCase('Ab-12Cd', 'none')).toBe('Ab-12Cd')
  })

  it('空串与非字母字符（中文）保持原样', () => {
    expect(applyScannerCase('', 'upper')).toBe('')
    expect(applyScannerCase('商品ABC', 'lower')).toBe('商品abc')
  })
})
