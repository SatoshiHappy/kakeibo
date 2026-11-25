// 次に振り込む額(表 TR)。正本: docs/設計/データと照合.md 表 TR
import { describe, expect, it } from 'vitest'
import { contributionAt, nextContribution, nextMonth, type Advance, type Payment } from '../worker/domain/contributions'

const adv = (id: number, amount: number, updatedAt: string): Advance => ({ expenseId: id, occurredOn: '2026-11-01', storeName: `店${id}`, amount, updatedAt })
const pay = (month: string, due: number, paid: number, advancesTotal: number, createdAt: string): Payment => ({ month, due, paid, advancesTotal, createdAt })
/** 内訳の和: 負担額 + 繰り越し − 立て替えの増減 = 次に振り込む額 */
const sums = (c: number, n: { amount: number; carried: number; advanceChange: number }) => expect(c + n.carried - n.advanceChange).toBe(n.amount)

describe('表 TR 振込の画面の人ごとの行', () => {
  it('TR1: 負担額が NULL なら次の振込を出さない(立て替え・記録があっても)', () => {
    expect(nextContribution(null, [pay('2026-11', 1000, 1000, 0, '2026-11-25T00:00:00Z')], [adv(1, 500, '2026-11-01T00:00:00Z')], '2026-12')).toBeNull()
  })
  it('TR2: 記録が無ければ今月分で、負担額 − 立て替えの全部。立て替えは全部が一覧に出る', () => {
    const n = nextContribution(180000, [], [adv(1, 3000, '2026-11-10T00:00:00Z'), adv(2, 500, '2026-11-12T00:00:00Z')], '2026-11')!
    expect(n).toEqual({
      month: '2026-11',
      amount: 176500,
      carried: 0,
      advanceChange: 3500,
      advances: [
        { expenseId: 1, occurredOn: '2026-11-01', storeName: '店1', amount: 3000 },
        { expenseId: 2, occurredOn: '2026-11-01', storeName: '店2', amount: 500 },
      ],
    })
    sums(180000, n)
  })
  it('TR2: 記録の後は次の月分。後から入れた・直した立て替えは増減に入り、一覧に出る(同じ秒は後に数える)', () => {
    // 11 月分の記録のとき立て替えは 3,000(差し引いて 177,000 を振り込んだ)
    const payments = [pay('2026-11', 180000, 177000, 3000, '2026-11-25T00:00:00Z')]
    const advances = [adv(1, 3000, '2026-11-10T00:00:00Z'), adv(2, 1000, '2026-12-03T00:00:00Z'), adv(3, 200, '2026-11-25T00:00:00Z')]
    const n = nextContribution(180000, payments, advances, '2026-12')!
    expect(n).toMatchObject({ month: '2026-12', amount: 178800, carried: 0, advanceChange: 1200 })
    expect(n.advances.map((a) => a.expenseId)).toEqual([2, 3])
    sums(180000, n)
  })
  it('TR2: 差し引いた後に立て替えを消すと増減が負になり、次の額が増える', () => {
    const n = nextContribution(180000, [pay('2026-11', 180000, 177000, 3000, '2026-11-25T00:00:00Z')], [], '2026-12')!
    expect(n).toMatchObject({ amount: 183000, carried: 0, advanceChange: -3000, advances: [] })
    sums(180000, n)
  })
  it('TR2: 多く振り込んだ差は繰り越して引き、負担額を後で変えても過去の月は記録の負担額のまま。月は年をまたぐ', () => {
    const n = nextContribution(200000, [pay('2026-11', 180000, 190000, 0, '2026-11-25T00:00:00Z'), pay('2026-12', 180000, 180000, 0, '2026-12-25T00:00:00Z')], [], '2026-12')!
    expect(n).toMatchObject({ month: '2027-01', amount: 190000, carried: -10000, advanceChange: 0, advances: [] })
    sums(200000, n)
  })
  it('TR3: 立て替えが負担額と同じなら 0', () => {
    expect(nextContribution(1000, [], [adv(1, 1000, '2026-11-01T00:00:00Z')], '2026-11')!.amount).toBe(0)
  })
  it('TR4: 立て替えが負担額より多ければ負。0 円で記録すると、多い分を次の月に繰り越す', () => {
    expect(nextContribution(1000, [], [adv(1, 1500, '2026-11-01T00:00:00Z')], '2026-11')!.amount).toBe(-500)
    const n = nextContribution(1000, [pay('2026-11', 1000, 0, 1500, '2026-11-25T00:00:00Z')], [adv(1, 1500, '2026-11-01T00:00:00Z')], '2026-12')!
    expect(n).toMatchObject({ month: '2026-12', amount: 500, carried: -500, advanceChange: 0 })
    sums(1000, n)
  })
})

describe('月に効く負担額(データと照合 §1.20)', () => {
  const amounts = [
    { fromMonth: '2026-11', amount: 180000 },
    { fromMonth: '2027-04', amount: 200000 },
    { fromMonth: '2027-10', amount: null },
  ]
  it('fromMonth が月以前で最も新しい行の額。境の月そのものから効き、前の月は前の額(並びは問わない)', () => {
    expect(contributionAt(amounts, '2026-10')).toBeNull()
    expect(contributionAt(amounts, '2026-11')).toBe(180000)
    expect(contributionAt(amounts, '2027-03')).toBe(180000)
    expect(contributionAt([...amounts].reverse(), '2027-04')).toBe(200000)
    expect(contributionAt(amounts, '2027-05')).toBe(200000)
    expect(contributionAt(amounts, '2027-10')).toBeNull() // この月から対象でない
    expect(contributionAt([], '2026-11')).toBeNull()
  })
  it('次の月は記録の最後の月の次(年をまたぐ)。記録が無ければ今月', () => {
    expect(nextMonth([], '2026-11')).toBe('2026-11')
    expect(nextMonth([pay('2026-11', 1, 1, 0, 'x'), pay('2026-12', 1, 1, 0, 'y')], '2026-11')).toBe('2027-01')
  })
})
