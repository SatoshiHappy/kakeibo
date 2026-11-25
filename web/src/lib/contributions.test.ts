import { describe, expect, it } from 'vitest'
import { amountSource, monthNumber, nextView, withAmount } from './contributions'

describe('表 TR の出し方(画面)', () => {
  it('TR2・TR3: 0 以上ならその額を出し、「振り込んだ」の初めの値もその額', () => {
    expect(nextView({ amount: 176500 })).toEqual({ shown: 176500, carry: null, initialPaid: 176500 })
    expect(nextView({ amount: 0 })).toEqual({ shown: 0, carry: null, initialPaid: 0 })
  })
  it('TR4: 負なら 0 円と次の月へ繰り越す額。初めの値は 0', () => {
    expect(nextView({ amount: -1 })).toEqual({ shown: 0, carry: 1, initialPaid: 0 })
  })
  it('月の数', () => {
    expect(monthNumber('2027-01')).toBe(1)
    expect(monthNumber('2026-12')).toBe(12)
  })
})

describe('負担額の画面(§4.16)', () => {
  it('書いた後の履歴は新しい月の順で、同じ月は置き換える', () => {
    const before = [
      { fromMonth: '2027-04', amount: 200000 },
      { fromMonth: '2026-11', amount: 180000 },
    ]
    expect(withAmount(before, '2027-01', 190000).map((a) => a.fromMonth)).toEqual(['2027-04', '2027-01', '2026-11'])
    expect(withAmount(before, '2026-11', null)).toEqual([
      { fromMonth: '2027-04', amount: 200000 },
      { fromMonth: '2026-11', amount: null },
    ])
  })
})

describe('負担額の画面の「どの月から」(§4.16)', () => {
  it('行が無ければまだ入れていない・この月の行ならこの月から・前の月の行ならその月から(なしの行でも同じ)', () => {
    expect(amountSource(null, '2026-11')).toEqual({ kind: 'none' })
    expect(amountSource({ fromMonth: '2026-11' }, '2026-11')).toEqual({ kind: 'this' })
    expect(amountSource({ fromMonth: '2026-10' }, '2026-11')).toEqual({ kind: 'from', fromMonth: '2026-10' })
  })
})
