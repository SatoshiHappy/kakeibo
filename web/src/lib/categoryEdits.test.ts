// 商品カテゴリだけ直す画面の表示(口の値 + 送っている途中の値)
import { describe, expect, it } from 'vitest'
import { shownCategories } from './categoryEdits'

describe('shownCategories', () => {
  it('送っている途中が無ければ口の値のまま', () => {
    expect(shownCategories([1, 2, 3], [])).toEqual([1, 2, 3])
  })
  it('送っている途中の値をその商品に重ねる(ほかの商品は口の値)', () => {
    expect(shownCategories([1, 2, 3], [{ seq: 1, index: 1, itemCategoryId: 9 }])).toEqual([1, 9, 3])
  })
  it('同じ商品を続けて選んだら、後に選んだ値(並びの順によらない)', () => {
    const pending = [
      { seq: 3, index: 0, itemCategoryId: 7 },
      { seq: 2, index: 0, itemCategoryId: 5 },
    ]
    expect(shownCategories([1, 2], pending)).toEqual([7, 2])
  })
})
