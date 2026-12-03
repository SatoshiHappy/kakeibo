import { describe, expect, it } from 'vitest'
import { axisTicks, manYen, monthBreakdown, monthRows, periodMonths, savingsBreakdown, savingsLine, signedTicks, totalsByKind, totalsSummary, type SavingsMonth } from './trend'

const p = (month: string, itemCategoryId: number, kind: string, amount: number) => ({ month, itemCategoryId, kind, amount })

describe('推移の表と内訳', () => {
  it('期間は今月で終わる n か月(年をまたぐ)', () => {
    expect(periodMonths('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02'])
  })
  it('月ごとに変動費の計・前の月との差・特別費の計。固定費は数えず、負はそのまま', () => {
    const rows = monthRows(['2026-10', '2026-11'], [p('2026-10', 1, 'variable', 1000), p('2026-10', 4, 'fixed', 9000), p('2026-11', 1, 'variable', -200), p('2026-11', 14, 'extra', 5000)])
    expect(rows).toEqual([
      { month: '2026-10', variable: 1000, diff: null, extra: 0 },
      { month: '2026-11', variable: -200, diff: -1200, extra: 5000 },
    ])
  })
  it('内訳は変動費の商品カテゴリだけを商品カテゴリの並び順に、0 の商品カテゴリは出さない', () => {
    const cats = [
      { id: 1, name: '食費', kind: 'variable' },
      { id: 3, name: '日用品', kind: 'variable' },
      { id: 2, name: '外食', kind: 'variable' },
      { id: 14, name: '旅行', kind: 'extra' },
    ]
    expect(monthBreakdown('2026-11', [p('2026-11', 2, 'variable', 300), p('2026-11', 1, 'variable', 100), p('2026-11', 3, 'variable', 0), p('2026-11', 14, 'extra', 9)], cats)).toEqual([
      { id: 1, name: '食費', amount: 100 },
      { id: 2, name: '外食', amount: 300 },
    ])
  })
})

describe('商品カテゴリごとの総計', () => {
  it('種類ごとに特別費・変動費・固定費・へそくりから・結婚資金からの順(表 M の totalsOrder)でまとめ、小計を出す(0 の商品カテゴリも並べる。商品カテゴリの無い種類は出さない)', () => {
    const g = totalsByKind([
      { itemCategoryId: 1, name: '食費', kind: 'variable', amount: 100 },
      { itemCategoryId: 4, name: '家賃', kind: 'fixed', amount: 9000 },
      { itemCategoryId: 14, name: '旅行', kind: 'extra', amount: 0 },
      { itemCategoryId: 8, name: '医療', kind: 'variable', amount: 50 },
    ])
    expect(g.map((x) => [x.label, x.total, x.rows.map((r) => r.name)])).toEqual([
      ['特別費', 0, ['旅行']],
      ['変動費', 150, ['食費', '医療']],
      ['固定費', 9000, ['家賃']],
    ])
    const all = totalsByKind([
      { itemCategoryId: 20, name: '結婚', kind: 'wedding', amount: 0 },
      { itemCategoryId: 15, name: 'へそくりから', kind: 'savings', amount: 300 },
      { itemCategoryId: 4, name: '家賃', kind: 'fixed', amount: 9000 },
    ])
    expect(all.map((x) => x.label)).toEqual(['固定費', 'へそくりから', '結婚資金から'])
  })
  it('M0: 表 M に無い種類の商品カテゴリは、その code の名前のまとまりで最後に出す(総計からは消さない)', () => {
    const g = totalsByKind([
      { itemCategoryId: 30, name: 'ローン', kind: 'loan', amount: 500 },
      { itemCategoryId: 1, name: '食費', kind: 'variable', amount: 100 },
    ])
    expect(g.map((x) => [x.label, x.total, x.rows.map((r) => r.name)])).toEqual([
      ['変動費', 100, ['食費']],
      ['loan', 500, ['ローン']],
    ])
  })
})

describe('合計の画面の箱', () => {
  it('期間の合計・変動費＋固定費(特別費・へそくりから・結婚資金からは入れない)・種類ごとの小計(表 M の並び)', () => {
    const s = totalsSummary([
      { itemCategoryId: 1, name: '食費', kind: 'variable', amount: 100 },
      { itemCategoryId: 4, name: '家賃', kind: 'fixed', amount: 9000 },
      { itemCategoryId: 14, name: '旅行', kind: 'extra', amount: 5000 },
      { itemCategoryId: 21, name: 'へそくりから', kind: 'savings', amount: 300 },
      { itemCategoryId: 16, name: '結婚', kind: 'wedding', amount: 20 },
      { itemCategoryId: 2, name: '外食', kind: 'variable', amount: -50 },
    ])
    expect(s).toEqual({
      total: 14370,
      living: 9050,
      kinds: [
        { kind: 'extra', label: '特別費', total: 5000 },
        { kind: 'variable', label: '変動費', total: 50 },
        { kind: 'fixed', label: '固定費', total: 9000 },
        { kind: 'savings', label: 'へそくりから', total: 300 },
        { kind: 'wedding', label: '結婚資金から', total: 20 },
      ],
    })
  })
})

describe('推移の縦軸の目盛り', () => {
  it('最大を超える切りのよい額まで、1・2・5 の刻みで 4 本前後(0 も入れる)', () => {
    expect(axisTicks(0)).toEqual([0, 1000])
    expect(axisTicks(101_530)).toEqual([0, 50_000, 100_000, 150_000])
    expect(axisTicks(100_000)).toEqual([0, 50_000, 100_000])
    expect(axisTicks(30_000)).toEqual([0, 10_000, 20_000, 30_000])
    expect(axisTicks(30_001)).toEqual([0, 20_000, 40_000])
  })
  it('目盛りの字は万の単位で小数 1 桁まで(千の単位は使わない)', () => {
    expect(manYen(0)).toBe('0')
    expect(manYen(50_000)).toBe('5万')
    expect(manYen(150_000)).toBe('15万')
    expect(manYen(2000)).toBe('0.2万')
  })
})

const sm = (month: string, cumulative: number, o: Partial<SavingsMonth> = {}): SavingsMonth => ({ month, budget: 10000, spent: 0, saved: 1000, withdrawn: 0, cumulative, estimated: false, ...o })

describe('表 I 推移のへそくり', () => {
  const months = ['2026-08', '2026-09', '2026-10', '2026-11']
  it('I1・I2・I3: 終わった月は実線、今月は前の月から点線、数え始めより前は打たない', () => {
    const l = savingsLine(months, [sm('2026-09', 2000), sm('2026-10', 5000), sm('2026-11', 9000, { estimated: true })])!
    expect(l.data).toEqual([
      { month: '2026-08', solid: null, est: null },
      { month: '2026-09', solid: 2000, est: null },
      { month: '2026-10', solid: 5000, est: 5000 },
      { month: '2026-11', solid: null, est: 9000 },
    ])
  })
  it('I2: 今月だけに点があるときは点線の点 1 つ。見込みの点の位置と額', () => {
    const l = savingsLine(months, [sm('2026-11', 3000, { estimated: true })])!
    expect(l.data.at(-1)).toEqual({ month: '2026-11', solid: null, est: 3000 })
    expect(l.estimate).toEqual({ index: 3, value: 3000 })
    expect(savingsLine(months, [sm('2026-10', 3000)])!.estimate).toBeNull()
  })
  it('I3: 口の今月より後の月(端末の時計が先に進んだとき)は点を打たない', () => {
    const l = savingsLine(months, [sm('2026-09', 2000), sm('2026-10', 5000, { estimated: true })])!
    expect(l.data.at(-1)).toEqual({ month: '2026-11', solid: null, est: null })
    expect(l.estimate).toEqual({ index: 2, value: 5000 })
  })
  it('I4: 期間に点が無ければ枠を出さない', () => {
    expect(savingsLine(months, [])).toBeNull()
    expect(savingsLine(months, [sm('2026-01', 100)])).toBeNull()
  })
  it('縦軸は 0 を含み、累計の最小と最大を覆う', () => {
    expect(savingsLine(months, [sm('2026-10', -7600), sm('2026-11', 31170, { estimated: true })])!.ticks).toEqual([-20000, 0, 20000, 40000])
    expect(signedTicks(0, 0)).toEqual([0, 1000])
    expect(signedTicks(0, 3000)).toEqual([0, 1000, 2000, 3000])
    expect(signedTicks(-3000, 0)).toEqual([-3000, -2000, -1000, 0])
  })
  it('I5: へそくりがありへそくりから使っていない → 予算・使った・へそくり', () => {
    expect(savingsBreakdown(sm('2026-10', 0, { budget: 117000, spent: 103030, saved: 13970, estimated: true }))).toEqual({
      saved: { budget: 117000, spent: 103030, saved: 13970, estimated: true },
      withdrawn: null,
    })
  })
  it('I6: へそくりがありへそくりから使った → 両方', () => {
    expect(savingsBreakdown(sm('2026-09', 0, { saved: -3400, withdrawn: 15000 }))).toMatchObject({ saved: { saved: -3400 }, withdrawn: 15000 })
  })
  it('I7: 予算の計が 0 でへそくりから使った → へそくりから使った行だけ', () => {
    expect(savingsBreakdown(sm('2026-09', 0, { budget: 0, saved: null, withdrawn: 15000 }))).toEqual({ saved: null, withdrawn: 15000 })
  })
  it('I7: 返品が上回った月は withdrawn が負のまま渡る(画面は + で出す)', () => {
    expect(savingsBreakdown(sm('2026-09', 0, { budget: 0, saved: null, withdrawn: -2000 }))).toEqual({ saved: null, withdrawn: -2000 })
  })
  it('I8: 予算の計が 0 でへそくりから使っていない → 出さない', () => {
    expect(savingsBreakdown(sm('2026-09', 0, { budget: 0, saved: null }))).toBeNull()
  })
  it('I9: 点が無い月 → 出さない', () => {
    expect(savingsBreakdown(undefined)).toBeNull()
  })
})
