import { describe, expect, it } from 'vitest'
import { monthNumber, nextView } from './contributions'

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
