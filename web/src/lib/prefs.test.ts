import { describe, expect, it } from 'vitest'
import { budgetRows, budgetTotal, kindOptions, moveId, parseBudget, type PrefItemCategory } from './prefs'

const c = (id: number, kind: string, budget: number | null, retired = false): PrefItemCategory => ({ id, name: `c${id}`, kind, retired, systemRole: null, carriesOver: false, budget, budgetFrom: budget === null ? null : '2026-11' })

describe('予算の計', () => {
  it('やめていない変動費の商品カテゴリの予算だけを足す(固定費・特別費・やめた商品カテゴリに残った予算は数えない)', () => {
    expect(budgetTotal([c(1, 'variable', 65000), c(2, 'variable', null), c(4, 'fixed', 101500), c(14, 'extra', 3000), c(9, 'variable', 999, true)])).toBe(65000)
  })
  it('並べるのは、やめていない変動費の商品カテゴリだけ(固定費・特別費・へそくりから・結婚資金から・未分類・やめたものは出さない)', () => {
    const uncategorized = { ...c(19, 'variable', null), systemRole: 'uncategorized' as const }
    const rows = budgetRows([c(1, 'variable', 65000), c(2, 'variable', null), c(4, 'fixed', null), c(14, 'extra', null), c(21, 'savings', null), c(16, 'wedding', null), uncategorized, c(9, 'variable', 999, true)])
    expect(rows.map((r) => r.id)).toEqual([1, 2])
  })
})

describe('予算の入力欄', () => {
  it('空は予算なし(null)、「65,000」は額、負や数でないものは読めない', () => {
    expect(parseBudget('')).toBeNull()
    expect(parseBudget(' ')).toBeNull()
    expect(parseBudget('65,000')).toBe(65000)
    expect(parseBudget('0')).toBe(0)
    expect(parseBudget('-1')).toBeUndefined()
    expect(parseBudget('abc')).toBeUndefined()
  })
})

describe('商品カテゴリの並びを動かす', () => {
  it('前へ・後ろへ入れ替え、端を越えるときは変えない', () => {
    expect(moveId([1, 2, 3], 2, -1)).toEqual([2, 1, 3])
    expect(moveId([1, 2, 3], 2, 1)).toEqual([1, 3, 2])
    expect(moveId([1, 2, 3], 1, -1)).toEqual([1, 2, 3])
    expect(moveId([1, 2, 3], 3, 1)).toEqual([1, 2, 3])
    expect(moveId([1, 2, 3], 9, 1)).toEqual([1, 2, 3])
  })
})

describe('商品カテゴリの小窓の種類の選択肢(表 M)', () => {
  it('足すとき・選べる種類の商品カテゴリを直すときは、表 M の並びの選べる種類だけ(結婚資金からは出さない)', () => {
    const selectable = [['variable', '変動費'], ['fixed', '固定費'], ['extra', '特別費'], ['savings', 'へそくりから']]
    expect(kindOptions(null).map((k) => [k.code, k.label])).toEqual(selectable)
    expect(kindOptions('savings').map((k) => [k.code, k.label])).toEqual(selectable)
  })
  it('M5: 選べない種類(結婚資金から)の商品カテゴリを直すときは、その code も選択肢の最後に残す', () => {
    expect(kindOptions('wedding').at(-1)).toEqual({ code: 'wedding', label: '結婚資金から' })
    expect(kindOptions('wedding')).toHaveLength(5)
  })
  it('M0: 表 M に無い種類の商品カテゴリを直すときは、その code も選択肢に残す(名前だけ直して種類を書き換えないため)', () => {
    expect(kindOptions('loan').at(-1)).toEqual({ code: 'loan', label: 'loan' })
    expect(kindOptions('loan')).toHaveLength(5)
  })
})
