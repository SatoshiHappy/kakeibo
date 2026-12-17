import { describe, expect, it } from 'vitest'
import { budgetRows, budgetTotal, categoryGroups, categoryMeta, kindOptions, parseBudget, type PrefItemCategory } from './prefs'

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

describe('商品カテゴリの画面の箱', () => {
  it('CG1・CG2・CG4 やめていないものを種類ごと(表 M の並び)に、口の並びのまま。やめたものは出さない', () => {
    const groups = categoryGroups([c(4, 'fixed', null), c(1, 'variable', 1), c(14, 'extra', null), c(3, 'variable', null), c(9, 'variable', null, true), c(16, 'wedding', null, true), c(21, 'savings', null)])
    expect(groups.map((g) => [g.kind, g.label, g.addable, g.rows.map((r) => r.id)])).toEqual([
      ['variable', '変動費', true, [1, 3]],
      ['fixed', '固定費', true, [4]],
      ['extra', '特別費', false, [14]], // 2026-12-18 から選べない種類(負担で選ぶ = 表 BD)。移行の前の端末の応答に残る分だけ足せない箱で出す
      ['savings', 'へそくりから', false, [21]],
    ])
  })
  it('CG1・CG2 選べる種類は空でも箱を出す(足せるように)。選べない種類(特別費・結婚資金から・へそくりから・自費)は、やめていないものがあるときだけ足せない箱で出す', () => {
    expect(categoryGroups([]).map((g) => g.kind)).toEqual(['variable', 'fixed'])
    const groups = categoryGroups([c(16, 'wedding', null)])
    expect(groups.map((g) => [g.kind, g.addable])).toEqual([['variable', true], ['fixed', true], ['wedding', false]])
  })
  it('M0・CG3: 表 M に無い種類は、code の名前の足せない箱で最後に出す', () => {
    const groups = categoryGroups([c(30, 'loan', null), c(9, 'variable', null, true)])
    expect(groups.at(-1)).toMatchObject({ kind: 'loan', label: 'loan', addable: false })
  })
})

describe('商品カテゴリの画面の行の下の字', () => {
  it('CG5・CG6・CG7 予算を持てるものは予算か「予算なし」、繰り越すものは「繰り越す」を足す。未分類・予算を持たない種類は予算も繰り越すも出さない', () => {
    expect(categoryMeta(c(1, 'variable', 60000))).toBe('予算 ¥60,000')
    expect(categoryMeta(c(2, 'variable', null))).toBe('予算なし')
    expect(categoryMeta({ ...c(5, 'variable', 25000), carriesOver: true })).toBe('予算 ¥25,000 · 繰り越す')
    expect(categoryMeta({ ...c(19, 'variable', null), systemRole: 'uncategorized' })).toBe('')
    expect(categoryMeta(c(4, 'fixed', null))).toBe('')
    // 種類を固定費へ変えても carriesOver は残るが、予算を持たない種類では出さない
    expect(categoryMeta({ ...c(4, 'fixed', null), carriesOver: true })).toBe('')
  })
})

describe('商品カテゴリの小窓の種類の選択肢(表 M)', () => {
  it('足すとき・選べる種類の商品カテゴリを直すときは、表 M の並びの選べる種類だけ(特別費・結婚資金から・へそくりから・自費は出さない)', () => {
    const selectable = [['variable', '変動費'], ['fixed', '固定費']]
    expect(kindOptions(null).map((k) => [k.code, k.label])).toEqual(selectable)
    expect(kindOptions('fixed').map((k) => [k.code, k.label])).toEqual(selectable)
  })
  it('M5: 選べない種類(結婚資金から)の商品カテゴリを直すときは、その code も選択肢の最後に残す', () => {
    expect(kindOptions('wedding').at(-1)).toEqual({ code: 'wedding', label: '結婚資金から' })
    expect(kindOptions('wedding')).toHaveLength(3)
    expect(kindOptions('savings').at(-1)).toEqual({ code: 'savings', label: 'へそくりから' })
  })
  it('M0: 表 M に無い種類の商品カテゴリを直すときは、その code も選択肢に残す(名前だけ直して種類を書き換えないため)', () => {
    expect(kindOptions('loan').at(-1)).toEqual({ code: 'loan', label: 'loan' })
    expect(kindOptions('loan')).toHaveLength(3)
  })
})
