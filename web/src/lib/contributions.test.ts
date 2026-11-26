import { describe, expect, it } from 'vitest'
import { amountSource, carriedLabel, diffText, homeMonth, latestMonth, monthCard, monthNumber, nextView, withAmount } from './contributions'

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

const rec = (month: string, expected: number, paid: number) => ({ month, due: 1000, paid, createdAt: `${month}-25T00:00:00Z`, carried: 0, advanceChange: 1000 - expected, expected, advances: [] })
const nx = (month: string) => ({ month, amount: 500, carried: 0, advanceChange: 500, advances: [] })

describe('表 TM 振込の画面の月ごとの人の行', () => {
  // 11 月分・12 月分を記録し、次は 2027-01
  const m = { next: nx('2027-01'), payments: [rec('2026-12', 900, 800), rec('2026-11', 1000, 1000)] }
  it('TM1: 見る月の記録があれば記録の行。最後の月だけ取り消せ、前の記録の月と差を出す', () => {
    expect(monthCard(m, '2026-12')).toMatchObject({ kind: 'recorded', latest: true, prevMonth: '2026-11', diff: 100, shownExpected: 900 })
    expect(monthCard(m, '2026-11')).toMatchObject({ kind: 'recorded', latest: false, prevMonth: null, diff: 0 })
    // 次の月が無くても記録は出す(優先順 TM1 → TM2)
    expect(monthCard({ next: null, payments: [rec('2026-11', 1000, 1000)] }, '2026-11')).toMatchObject({ kind: 'recorded' })
  })
  it('TM1: 引く額が多かった月の振り込む額は 0 円で、0 円の記録の差は負(次の振込から引く)', () => {
    expect(monthCard({ next: null, payments: [rec('2026-11', -500, 0)] }, '2026-11')).toMatchObject({ diff: -500, shownExpected: 0 })
  })
  it('TM1: 振り込む額の 0 円の境(−1・0・1)と、差の境(振り込んだ額が 1 少ない・同じ・1 多い)', () => {
    const one = (expected: number, paid: number) => monthCard({ next: null, payments: [rec('2026-11', expected, paid)] }, '2026-11')
    expect(one(-1, 0)).toMatchObject({ shownExpected: 0, diff: -1 })
    expect(one(0, 0)).toMatchObject({ shownExpected: 0, diff: 0 })
    expect(one(1, 0)).toMatchObject({ shownExpected: 1, diff: 1 })
    expect(one(1000, 999)).toMatchObject({ shownExpected: 1000, diff: 1 })
    expect(one(1000, 1000)).toMatchObject({ diff: 0 })
    expect(one(1000, 1001)).toMatchObject({ diff: -1 })
  })
  it('TM2: 記録が無く次の月が無ければ負担額がありません', () => {
    expect(monthCard({ next: null, payments: [] }, '2026-11')).toEqual({ kind: 'noContribution' })
    expect(monthCard({ next: null, payments: [rec('2026-11', 1000, 1000)] }, '2026-12')).toEqual({ kind: 'noContribution' })
  })
  it('TM3: 次の月を見ていれば振り込む額。前の記録の月は最後の記録の月', () => {
    expect(monthCard(m, '2027-01')).toEqual({ kind: 'due', next: nx('2027-01'), prevMonth: '2026-12' })
    expect(monthCard({ next: nx('2026-11'), payments: [] }, '2026-11')).toMatchObject({ kind: 'due', prevMonth: null })
  })
  it('TM4: 次の月より前の記録の無い月は記録なし', () => {
    expect(monthCard(m, '2026-10')).toEqual({ kind: 'none' })
  })
  it('TM5: 次の月より後の月は、次の月がまだ', () => {
    expect(monthCard(m, '2027-02')).toEqual({ kind: 'earlier', month: '2027-01' })
  })
  it('TM1 の差の行: 少なく振り込んだ(1)は次に足す・同じ(0)は出さない・多い(−1)は次から引く', () => {
    expect(diffText(1)).toBe('¥1 少なく振り込んだ → 次の振込に足す')
    expect(diffText(0)).toBeNull()
    expect(diffText(-1)).toBe('¥1 を次の振込から引く')
    expect(diffText(-6120)).toBe('¥6,120 を次の振込から引く')
  })
  it('繰り越しの行の名前: 正は不足・負は多い分・0 は出さない', () => {
    expect(carriedLabel(2000, '2026-11')).toBe('11月分の不足')
    expect(carriedLabel(-1, '2026-12')).toBe('12月分の多い分')
    expect(carriedLabel(0, '2026-11')).toBeNull()
  })
  it('開いたときの月は次の月の最も前の月(無ければ今月)。› は今月・次の月・記録の月の最も後まで', () => {
    const a = { next: nx('2026-12'), payments: [rec('2026-11', 1000, 1000)] }
    const b = { next: nx('2026-11'), payments: [] }
    const none = { next: null, payments: [rec('2027-03', 1000, 1000)] }
    expect(homeMonth([a, b], '2026-10')).toBe('2026-11')
    expect(homeMonth([a, b, none], '2026-10')).toBe('2026-11')
    expect(homeMonth([{ next: null }], '2026-10')).toBe('2026-10')
    expect(latestMonth([a, b], '2026-10')).toBe('2026-12')
    expect(latestMonth([a, b, none], '2026-10')).toBe('2027-03')
    expect(latestMonth([b], '2027-01')).toBe('2027-01')
  })
})
