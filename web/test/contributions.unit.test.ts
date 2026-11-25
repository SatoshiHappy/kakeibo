// 次に振り込む額(表 TR)。正本: docs/設計/データと照合.md 表 TR
import { describe, expect, it } from 'vitest'
import { contributionAt, effectiveAmountRow } from '../shared/contributions'
import { nextContribution, nextMonth, type Advance, type Payment } from '../worker/domain/contributions'

const adv = (id: number, amount: number, updatedAt: string): Advance => ({ expenseId: id, occurredOn: '2026-11-01', storeName: `店${id}`, amount, updatedAt })
const pay = (month: string, due: number, paid: number, advancesTotal: number, createdAt: string): Payment => ({ month, due, paid, advancesTotal, createdAt })
/** 内訳の和: 負担額 + 繰り越し − 立て替えの増減 = 次に振り込む額 */
const sums = (c: number, n: { amount: number; carried: number; advanceChange: number }) => expect(c + n.carried - n.advanceChange).toBe(n.amount)

describe('表 TR 振込の画面の人ごとの行', () => {
  it('TR2: 記録が無いとき(次の月は負担額のある最初の月)は、負担額 − 立て替えの全部。立て替えは全部が一覧に出る', () => {
    const n = nextContribution('2026-11', 180000, [], [adv(1, 3000, '2026-11-10T00:00:00Z'), adv(2, 500, '2026-11-12T00:00:00Z')])!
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
    const n = nextContribution('2026-12', 180000, payments, advances)!
    expect(n).toMatchObject({ month: '2026-12', amount: 178800, carried: 0, advanceChange: 1200 })
    expect(n.advances.map((a) => a.expenseId)).toEqual([2, 3])
    sums(180000, n)
  })
  it('TR2: 差し引いた後に立て替えを消すと増減が負になり、次の額が増える', () => {
    const n = nextContribution('2026-12', 180000, [pay('2026-11', 180000, 177000, 3000, '2026-11-25T00:00:00Z')], [])!
    expect(n).toMatchObject({ amount: 183000, carried: 0, advanceChange: -3000, advances: [] })
    sums(180000, n)
  })
  it('TR2: 多く振り込んだ差は繰り越して引き、負担額を後で変えても過去の月は記録の負担額のまま。月は年をまたぐ', () => {
    const n = nextContribution('2027-01', 200000, [pay('2026-11', 180000, 190000, 0, '2026-11-25T00:00:00Z'), pay('2026-12', 180000, 180000, 0, '2026-12-25T00:00:00Z')], [])!
    expect(n).toMatchObject({ month: '2027-01', amount: 190000, carried: -10000, advanceChange: 0, advances: [] })
    sums(200000, n)
  })
  it('TR3: 立て替えが負担額と同じなら 0', () => {
    expect(nextContribution('2026-11', 1000, [], [adv(1, 1000, '2026-11-01T00:00:00Z')])!.amount).toBe(0)
  })
  it('TR4: 立て替えが負担額より多ければ負。0 円で記録すると、多い分を次の月に繰り越す', () => {
    expect(nextContribution('2026-11', 1000, [], [adv(1, 1500, '2026-11-01T00:00:00Z')])!.amount).toBe(-500)
    const n = nextContribution('2026-12', 1000, [pay('2026-11', 1000, 0, 1500, '2026-11-25T00:00:00Z')], [adv(1, 1500, '2026-11-01T00:00:00Z')])!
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
  const p = (month: string) => pay(month, 1, 1, 0, 'x')
  it('表 TN の TN1: 記録が無ければ負担額のある最初の月(なしの行より後)', () => {
    expect(nextMonth([], amounts)).toBe('2026-11')
    expect(nextMonth([], [{ fromMonth: '2026-09', amount: null }, ...amounts])).toBe('2026-11')
  })
  it('表 TN の TN3: 起点に額があれば最後の記録の次の月(年をまたぐ。境の月そのもの)', () => {
    expect(nextMonth([p('2026-11'), p('2026-12')], amounts)).toBe('2027-01')
    expect(nextMonth([p('2027-03')], amounts)).toBe('2027-04')
  })
  it('表 TN の TN2: 記録が無く額のある行も無ければ次の月は無い(TR1)', () => {
    expect(nextMonth([], [])).toBeNull()
    expect(nextMonth([], [{ fromMonth: '2026-11', amount: null }])).toBeNull()
  })
  it('表 TN の TN5: 起点がなし・後に額が無ければ次の月は無い(TR1)', () => {
    expect(nextMonth([p('2027-09')], amounts)).toBeNull() // 2027-10 からなし
    expect(nextMonth([p('2026-09')], [{ fromMonth: '2026-11', amount: null }])).toBeNull() // 起点に行が無い
  })
  it('表 TN の TN4: 起点がなし・行が無いなら、後の額のある最も古い月(なしの期間を飛ばす)', () => {
    const gap = [
      { fromMonth: '2026-11', amount: 180000 },
      { fromMonth: '2026-12', amount: null },
      { fromMonth: '2027-02', amount: 200000 },
    ]
    expect(nextMonth([p('2026-11')], gap)).toBe('2027-02') // 起点 2026-12 がなし
    expect(nextMonth([p('2026-09')], [{ fromMonth: '2026-11', amount: 180000 }])).toBe('2026-11') // 起点 2026-10 に行が無い
  })
  it('表 TN の TN3: なしの期間の後も、起点に額があれば起点', () => {
    const gap = [
      { fromMonth: '2026-11', amount: 180000 },
      { fromMonth: '2026-12', amount: null },
      { fromMonth: '2027-02', amount: 200000 },
    ]
    expect(nextMonth([p('2026-10')], gap)).toBe('2026-11')
    expect(nextMonth([p('2027-02')], gap)).toBe('2027-03')
  })
})

describe('月に効く行(画面の負担額の画面も使う。データと照合 §4.16)', () => {
  it('効く行そのもの(額と効き始めた月)。境の月そのものはその行、前の月は前の行、無ければ null', () => {
    const rows = [
      { fromMonth: '2027-04', amount: 200000 },
      { fromMonth: '2026-11', amount: 180000 },
    ]
    expect(effectiveAmountRow(rows, '2027-03')).toEqual({ fromMonth: '2026-11', amount: 180000 })
    expect(effectiveAmountRow(rows, '2027-04')).toEqual({ fromMonth: '2027-04', amount: 200000 })
    expect(effectiveAmountRow(rows, '2026-10')).toBeNull()
  })
})
