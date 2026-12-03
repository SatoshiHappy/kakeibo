// シートを引いて閉じる長さ(src/components/useSheetDrag.ts)
import { describe, expect, it } from 'vitest'
import { sheetDragCloses } from './useSheetDrag'

describe('シートを引いて閉じる', () => {
  it('80px 以上引いて離したら閉じる。79px までは戻す', () => {
    expect(sheetDragCloses(79)).toBe(false)
    expect(sheetDragCloses(80)).toBe(true)
    expect(sheetDragCloses(81)).toBe(true)
    expect(sheetDragCloses(0)).toBe(false)
  })
})
