// へそくりの計算だけの関数(worker/domain/savings.ts)の単体テスト。表 P・表 Z(データと照合 §4.13)。
// 口を通す結合テストは home.test.ts。ここは D1 を使わず Node でも走る(名前が *.unit.test.ts = ミューテーションテストの対象。基盤 §8.3 の段 0)
import { describe, expect, it } from 'vitest'
import { savings, savingsMonths } from '../worker/domain/savings'

const THIS = '2026-11'
const none = new Map<string, number>()
/** 月 → 効く予算の計(口が SQL で読む) */
const totals = (...pairs: [string, number][]) => new Map(pairs)

describe('月ごとのへそくり(表 P)', () => {
  it('予算もへそくりから使った支出も無ければ、点は無い', () => {
    expect(savingsMonths(null, none, none, none, THIS)).toEqual([])
  })

  it('P1: 終わった月で予算の計が 1 円以上なら、予算残を累計に足す(超えた月は負で引く)', () => {
    const months = savingsMonths('2026-09', totals(['2026-09', 1000], ['2026-10', 1000], [THIS, 1000]), new Map([['2026-09', 600], ['2026-10', 1300]]), none, THIS)
    expect(months.map((m) => [m.month, m.saved, m.cumulative, m.estimated])).toEqual([
      ['2026-09', 400, 400, false],
      ['2026-10', -300, 100, false],
      ['2026-11', 1000, 1100, true],
    ])
    expect(savings(months)).toEqual({ total: 100, months: 2, current: 1000 })
  })

  it('P2: 終わった月で予算の計が 0 なら足さず、数えない', () => {
    const months = savingsMonths('2026-09', totals(['2026-09', 1000], ['2026-10', 0], [THIS, 0]), new Map([['2026-10', 500]]), none, THIS)
    expect(months[1]).toMatchObject({ month: '2026-10', budget: 0, saved: null, cumulative: 1000 })
    expect(savings(months)).toEqual({ total: 1000, months: 1, current: null })
  })

  it('P3: 今月で予算の計が 1 円以上なら、累計に足さず current に出す', () => {
    const months = savingsMonths(THIS, totals([THIS, 800]), new Map([[THIS, 300]]), none, THIS)
    expect(months).toEqual([{ month: THIS, budget: 800, spent: 300, saved: 500, withdrawn: 0, cumulative: 500, estimated: true }])
    expect(savings(months)).toEqual({ total: 0, months: 0, current: 500 })
  })

  it('P4: 今月で予算の計が 0 なら current は null', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 0]), none, none, THIS)
    expect(months.at(-1)).toMatchObject({ month: THIS, budget: 0, saved: null, estimated: true })
    expect(savings(months)).toEqual({ total: 1000, months: 1, current: null })
  })

  it('予算の計の無い月は 0(予算の行のいちばん古い月より前の、へそくりから使った月など)', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 1000]), none, new Map([['2026-09', 200]]), THIS)
    expect(months.map((m) => [m.month, m.budget])).toEqual([
      ['2026-09', 0],
      ['2026-10', 1000],
      [THIS, 1000],
    ])
  })

  it('点は今月で止まる(先の月の予算の行があっても先の月の点は作らない)', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 1000], ['2026-12', 5000]), none, none, THIS)
    expect(months.map((m) => m.month)).toEqual(['2026-10', THIS])
    expect(months.at(-1)!.budget).toBe(1000)
  })
})

describe('へそくりから引く支出(表 Z)', () => {
  it('Z1: 前の月に使った分は、予算を入れる前の月でも累計から引く(数え始めは使った月)', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 1000]), new Map([['2026-10', 1000]]), new Map([['2026-08', 200]]), THIS)
    expect(months[0]).toMatchObject({ month: '2026-08', budget: 0, saved: null, withdrawn: 200, cumulative: -200 })
    expect(savings(months)).toEqual({ total: -200, months: 1, current: 1000 })
  })

  it('Z2: 今月に使った分は、月の終わりを待たずに累計から引く', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 1000]), new Map([['2026-10', 400]]), new Map([[THIS, 250]]), THIS)
    expect(months.at(-1)).toMatchObject({ month: THIS, withdrawn: 250, cumulative: 600 - 250 + 1000 })
    expect(savings(months)).toEqual({ total: 350, months: 1, current: 1000 })
  })

  it('返品(負の額)は引いた分を戻す', () => {
    const months = savingsMonths('2026-10', totals(['2026-10', 1000], [THIS, 1000]), new Map([['2026-10', 1000]]), new Map([['2026-10', 500], [THIS, -500]]), THIS)
    expect(savings(months).total).toBe(0)
  })
})

describe('ホームのへそくり', () => {
  it('点が無ければ 0・0・null', () => {
    expect(savings([])).toEqual({ total: 0, months: 0, current: null })
  })
})
