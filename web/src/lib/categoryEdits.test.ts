// 商品カテゴリと負担だけ直す画面の表示(口の値 + 送っている途中の値)
import { describe, expect, it } from 'vitest'
import { shownCategories, type ItemChoice } from './categoryEdits'

const c = (itemCategoryId: number): ItemChoice => ({ itemCategoryId, burden: 'household', burdenUserId: null })

describe('shownCategories', () => {
  it('送っている途中が無ければ口の値のまま', () => {
    expect(shownCategories([c(1), c(2), c(3)], [])).toEqual([c(1), c(2), c(3)])
  })
  it('送っている途中の値をその商品に重ねる(ほかの商品は口の値)。負担も組で重ねる', () => {
    const extra: ItemChoice = { itemCategoryId: 9, burden: 'extra', burdenUserId: null }
    expect(shownCategories([c(1), c(2), c(3)], [{ seq: 1, index: 1, choice: extra }])).toEqual([c(1), extra, c(3)])
  })
  it('同じ商品を続けて選んだら、後に選んだ値(並びの順によらない)', () => {
    const pending = [
      { seq: 3, index: 0, choice: c(7) },
      { seq: 2, index: 0, choice: c(5) },
    ]
    expect(shownCategories([c(1), c(2)], pending)).toEqual([c(7), c(2)])
  })
})
