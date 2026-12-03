// シートの計算(src/lib/sheet.ts)
import { describe, expect, it } from 'vitest'
import { isBackdropPoint, sheetDragCloses } from './sheet'

describe('シートを引いて閉じる', () => {
  it('80px 以上引いて離したら閉じる。79px までは戻す', () => {
    expect(sheetDragCloses(79)).toBe(false)
    expect(sheetDragCloses(80)).toBe(true)
    expect(sheetDragCloses(81)).toBe(true)
    expect(sheetDragCloses(0)).toBe(false)
  })
})

describe('シートの外を押したか', () => {
  const r = { left: 10, right: 410, top: 300, bottom: 900 }
  it('シートの縁(余白を含む)の上と内側は外でない', () => {
    expect(isBackdropPoint(10, 300, r)).toBe(false)
    expect(isBackdropPoint(410, 900, r)).toBe(false)
    expect(isBackdropPoint(200, 600, r)).toBe(false)
  })
  it('縁より 1px 外は外', () => {
    expect(isBackdropPoint(9, 600, r)).toBe(true)
    expect(isBackdropPoint(411, 600, r)).toBe(true)
    expect(isBackdropPoint(200, 299, r)).toBe(true)
    expect(isBackdropPoint(200, 901, r)).toBe(true)
  })
})
