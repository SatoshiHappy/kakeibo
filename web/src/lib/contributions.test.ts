import { describe, expect, it } from 'vitest'
import { amountRows, monthChoices, monthNumber, nextView, withAmount } from './contributions'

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
  it('いつからの選択肢は今月の 12 か月前から 12 か月先まで(年をまたぐ)。履歴にもっと前の月があればそこから', () => {
    const c = monthChoices('2026-11', [])
    expect([c[0], c[12], c.at(-1), c.length]).toEqual(['2025-11', '2026-11', '2027-11', 25])
    expect(monthChoices('2026-11', [{ fromMonth: '2025-10' }, { fromMonth: '2026-01' }])[0]).toBe('2025-10')
    expect(monthChoices('2026-11', [{ fromMonth: '2025-11' }])[0]).toBe('2025-11')
  })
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
  it('履歴の印は、今月に効く行が今・後の月が予定・前の行が前(境の月そのものは今)', () => {
    const rows = [
      { fromMonth: '2027-04', amount: 200000 },
      { fromMonth: '2026-11', amount: 180000 },
      { fromMonth: '2026-01', amount: 150000 },
    ]
    expect(amountRows(rows, '2026-11').map((r) => r.when)).toEqual(['future', 'current', 'past'])
    expect(amountRows(rows, '2026-10').map((r) => r.when)).toEqual(['future', 'future', 'current'])
    expect(amountRows(rows, '2027-04').map((r) => r.when)).toEqual(['current', 'past', 'past'])
    expect(amountRows(rows.slice(0, 1), '2026-11').map((r) => r.when)).toEqual(['future'])
  })
})
