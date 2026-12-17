// 次に振り込む額(表 TR)。正本: docs/設計/データと照合.md 表 TR
import { describe, expect, it } from 'vitest'
import { contributionAt, effectiveAmountRow } from '../shared/contributions'
import { extraShares, extrasTotalOf,
  personalTotalOf, nextContribution, nextMonth, pendingExtraShares, recordedContributions, splitExtra, type Advance, type ExtraShare, type Payment } from '../worker/domain/contributions'

const adv = (id: number, amount: number, updatedAt: string): Advance => ({ expenseId: id, occurredOn: '2026-11-01', storeName: `店${id}`, amount, updatedAt })
const pay = (month: string, due: number, paid: number, advancesTotal: number, createdAt: string, extrasTotal = 0, personalTotal = 0): Payment => ({ month, due, paid, advancesTotal, extrasTotal, personalTotal, createdAt })
/** 内訳の和: 負担額 + 繰り越し − 立て替えの増減 = 次に振り込む額 */
const sums = (c: number, n: { amount: number; carried: number; advanceChange: number; extraChange: number; personalChange: number }) =>
  expect(c + n.carried - n.advanceChange + n.extraChange + n.personalChange).toBe(n.amount)

describe('表 TR 振込の画面の人ごとの行', () => {
  it('TR2: 記録が無いとき(次の月は負担額のある最初の月)は、負担額 − 立て替えの全部。立て替えは全部が一覧に出る', () => {
    const n = nextContribution('2026-11', 180000, [], [adv(1, 3000, '2026-11-10T00:00:00Z'), adv(2, 500, '2026-11-12T00:00:00Z')], [])!
    expect(n).toEqual({
      month: '2026-11',
      amount: 176500,
      carried: 0,
      advanceChange: 3500,
      extraChange: 0,
      personalChange: 0,
      advances: [
        { expenseId: 1, occurredOn: '2026-11-01', storeName: '店1', amount: 3000 },
        { expenseId: 2, occurredOn: '2026-11-01', storeName: '店2', amount: 500 },
      ],
      extras: [],
    })
    sums(180000, n)
  })
  it('TR2: 記録の後は次の月分。後から入れた・直した立て替えは増減に入り、一覧に出る(同じ秒は後に数える)', () => {
    // 11 月分の記録のとき立て替えは 3,000(差し引いて 177,000 を振り込んだ)
    const payments = [pay('2026-11', 180000, 177000, 3000, '2026-11-25T00:00:00Z')]
    const advances = [adv(1, 3000, '2026-11-10T00:00:00Z'), adv(2, 1000, '2026-12-03T00:00:00Z'), adv(3, 200, '2026-11-25T00:00:00Z')]
    const n = nextContribution('2026-12', 180000, payments, advances, [])!
    expect(n).toMatchObject({ month: '2026-12', amount: 178800, carried: 0, advanceChange: 1200 })
    expect(n.advances.map((a) => a.expenseId)).toEqual([2, 3])
    sums(180000, n)
  })
  it('TR2: 差し引いた後に立て替えを消すと増減が負になり、次の額が増える', () => {
    const n = nextContribution('2026-12', 180000, [pay('2026-11', 180000, 177000, 3000, '2026-11-25T00:00:00Z')], [], [])!
    expect(n).toMatchObject({ amount: 183000, carried: 0, advanceChange: -3000, advances: [] })
    sums(180000, n)
  })
  it('TR2: 多く振り込んだ差は繰り越して引き、負担額を後で変えても過去の月は記録の負担額のまま。月は年をまたぐ', () => {
    const n = nextContribution('2027-01', 200000, [pay('2026-11', 180000, 190000, 0, '2026-11-25T00:00:00Z'), pay('2026-12', 180000, 180000, 0, '2026-12-25T00:00:00Z')], [], [])!
    expect(n).toMatchObject({ month: '2027-01', amount: 190000, carried: -10000, advanceChange: 0, advances: [] })
    sums(200000, n)
  })
  it('TR3: 立て替えが負担額と同じなら 0', () => {
    expect(nextContribution('2026-11', 1000, [], [adv(1, 1000, '2026-11-01T00:00:00Z')], [])!.amount).toBe(0)
  })
  it('TR4: 立て替えが負担額より多ければ負。0 円で記録すると、多い分を次の月に繰り越す', () => {
    expect(nextContribution('2026-11', 1000, [], [adv(1, 1500, '2026-11-01T00:00:00Z')], [])!.amount).toBe(-500)
    const n = nextContribution('2026-12', 1000, [pay('2026-11', 1000, 0, 1500, '2026-11-25T00:00:00Z')], [adv(1, 1500, '2026-11-01T00:00:00Z')], [])!
    expect(n).toMatchObject({ month: '2026-12', amount: 500, carried: -500, advanceChange: 0 })
    sums(1000, n)
  })
})

describe('表 TR の記録の内訳', () => {
  it('記録が無ければ空。1 件目は前の記録が無いので繰り越し 0・立て替えは記録したときの和・一覧は記録の前に入れた立て替え', () => {
    expect(recordedContributions([], [], [])).toEqual([])
    const r = recordedContributions([pay('2026-11', 180000, 160000, 18000, '2026-11-28T00:00:00Z')], [adv(1, 18000, '2026-11-10T00:00:00Z'), adv(2, 500, '2026-11-28T00:00:00Z')], [])
    expect(r).toEqual([
      {
        month: '2026-11',
        due: 180000,
        paid: 160000,
        createdAt: '2026-11-28T00:00:00Z',
        carried: 0,
        advanceChange: 18000,
        extraChange: 0,
        personalChange: 0,
        expected: 162000,
        advances: [{ expenseId: 1, occurredOn: '2026-11-01', storeName: '店1', amount: 18000 }],
        extras: [],
      },
    ])
  })
  it('2 件目以後は前の記録からの差: 繰り越し = 前の記録の振り込む額 − 振り込んだ額。新しい月の順で、次の振込の繰り越しとつながる', () => {
    const payments = [pay('2026-12', 180000, 164320, 35680, '2026-12-27T00:00:00Z'), pay('2026-11', 180000, 160000, 18000, '2026-11-28T00:00:00Z')]
    const advances = [adv(1, 18000, '2026-11-10T00:00:00Z'), adv(2, 17680, '2026-11-28T00:00:00Z'), adv(3, 100, '2026-12-27T00:00:00Z')]
    const [dec, nov] = recordedContributions(payments, advances, [])
    expect(nov).toMatchObject({ month: '2026-11', carried: 0, advanceChange: 18000, expected: 162000 })
    expect(dec).toMatchObject({ month: '2026-12', carried: 2000, advanceChange: 17680, expected: 164320 })
    // 境の秒は後の記録に数える(adv 2 は 11 月分の記録と同じ秒 → 12 月分、adv 3 は 12 月分と同じ秒 → 次の振込)
    expect(dec!.advances.map((a) => a.expenseId)).toEqual([2])
    expect(nov!.advances.map((a) => a.expenseId)).toEqual([1])
    const next = nextContribution('2027-01', 180000, payments, advances, [])
    expect(next.carried).toBe(dec!.expected - dec!.paid)
  })
  it('引く額が多い月は振り込む額が負になり、0 円の記録の差は次の振込から引く分', () => {
    const [r] = recordedContributions([pay('2026-11', 1000, 0, 1500, '2026-11-25T00:00:00Z')], [adv(1, 1500, '2026-11-01T00:00:00Z')], [])
    expect(r).toMatchObject({ carried: 0, advanceChange: 1500, expected: -500 })
    expect(nextContribution('2026-12', 1000, [pay('2026-11', 1000, 0, 1500, '2026-11-25T00:00:00Z')], [], []).carried).toBe(r!.expected - r!.paid)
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

const ext = (id: number, amount: number, share: number, updatedAt: string, createdAt = updatedAt): ExtraShare => ({ expenseId: id, occurredOn: '2026-11-08', storeName: `店${id}`, burdenUserId: null, amount, share, updatedAt, createdAt })
const people2 = [
  { userId: 1, contribution: 180000 },
  { userId: 2, contribution: 120000 },
]
const asMap = (m: Map<number, number>) => Object.fromEntries(m)

describe('表 TX 特別費の上乗せの分け方', () => {
  it('TX1: 効く負担額が 0 より大きい人がいなければ分けない(上乗せしない)', () => {
    expect(asMap(splitExtra(64000, []))).toEqual({})
    expect(asMap(splitExtra(64000, [{ userId: 1, contribution: 0 }]))).toEqual({})
  })
  it('TX2: 1 人だけなら全額。負担額 0 の人は分けに入らない', () => {
    expect(asMap(splitExtra(64000, [{ userId: 1, contribution: 1 }, { userId: 2, contribution: 0 }]))).toEqual({ 1: 64000 })
  })
  it('TX3: 割り切れれば負担額の比のとおり', () => {
    expect(asMap(splitExtra(64000, people2))).toEqual({ 1: 38400, 2: 25600 })
  })
  it('TX4: 端数は切り捨ての残りの大きい人から 1 円ずつ配り、和は額と同じ', () => {
    // 1 × 0.6 = 0.6・0.4 → 残りの大きい 1 に 1 円
    expect(asMap(splitExtra(1, people2))).toEqual({ 1: 1, 2: 0 })
    // 3 × 0.6 = 1.8・1.2 → 1・1 の後、残りの大きい 1 に 1 円
    expect(asMap(splitExtra(3, people2))).toEqual({ 1: 2, 2: 1 })
    // 294,816 × 0.6 = 176,889.6・117,926.4
    expect(asMap(splitExtra(294816, people2))).toEqual({ 1: 176890, 2: 117926 })
    // 残りが同じなら負担額の大きい人、さらに同じなら id の小さい人
    expect(asMap(splitExtra(1, [{ userId: 2, contribution: 5 }, { userId: 1, contribution: 5 }]))).toEqual({ 1: 1, 2: 0 })
    expect(asMap(splitExtra(2, [{ userId: 1, contribution: 1 }, { userId: 2, contribution: 1 }, { userId: 3, contribution: 1 }]))).toEqual({ 1: 1, 2: 1, 3: 0 })
  })
  it('TX5: 負の額(返金)も同じ規則で、和は額と同じ', () => {
    expect(asMap(splitExtra(-3, people2))).toEqual({ 1: -2, 2: -1 })
    expect(asMap(splitExtra(-64000, people2))).toEqual({ 1: -38400, 2: -25600 })
  })
  it('TX6: 額が 0 なら全員 0', () => {
    expect(asMap(splitExtra(0, people2))).toEqual({ 1: 0, 2: 0 })
  })
  it('大きい額でも誤差なく分ける(負担額の上限 × 額)', () => {
    const m = splitExtra(99_999_999, [{ userId: 1, contribution: 99_999_999 }, { userId: 2, contribution: 1 }])
    expect(m.get(1)! + m.get(2)!).toBe(99_999_999)
  })
  it('支出ごとに、その月に効く負担額の比で分け、分が 0 の件は一覧から除く。負担額の始まる前の月の特別費は上乗せしない', () => {
    const amounts1 = [{ fromMonth: '2026-11', amount: 90000 }, { fromMonth: '2026-12', amount: 180000 }]
    const amounts2 = [{ fromMonth: '2026-11', amount: 60000 }, { fromMonth: '2026-12', amount: 0 }]
    const extras = [
      { expenseId: 1, occurredOn: '2026-10-30', storeName: 'a', burdenUserId: null, amount: 500000, updatedAt: 'x', createdAt: 'x' },
      { expenseId: 2, occurredOn: '2026-11-08', storeName: 'b', burdenUserId: null, amount: 1000, updatedAt: 'x', createdAt: 'x' },
      { expenseId: 3, occurredOn: '2026-12-01', storeName: 'c', burdenUserId: null, amount: 1000, updatedAt: 'x', createdAt: 'x' },
    ]
    const by = extraShares(extras, [
      { userId: 1, amounts: amounts1 },
      { userId: 2, amounts: amounts2 },
      { userId: 3, amounts: [] },
    ])
    expect(by.get(1)!.map((x) => [x.expenseId, x.share])).toEqual([
      [2, 600],
      [3, 1000],
    ])
    expect(by.get(2)!.map((x) => [x.expenseId, x.share])).toEqual([[2, 400]])
    expect(by.get(3)).toEqual([])
    expect(extrasTotalOf(by.get(1)!)).toBe(1600)
  })
  it('BD4: 自費は負担額の比によらず、その人に全額(その月の負担額が無い・0 の人でも落とさない)。同じ支出の特別費とは別の行', () => {
    const extras = [
      { expenseId: 1, occurredOn: '2026-10-30', storeName: 'a', burdenUserId: 3, amount: 700, updatedAt: 'x', createdAt: 'x' },
      { expenseId: 2, occurredOn: '2026-11-08', storeName: 'b', burdenUserId: 2, amount: 500, updatedAt: 'x', createdAt: 'x' },
      { expenseId: 2, occurredOn: '2026-11-08', storeName: 'b', burdenUserId: null, amount: 1000, updatedAt: 'x', createdAt: 'x' },
    ]
    const by = extraShares(extras, [
      { userId: 2, amounts: [{ fromMonth: '2026-11', amount: 60000 }] },
      { userId: 3, amounts: [] },
    ])
    expect(by.get(3)!.map((x) => [x.expenseId, x.share])).toEqual([[1, 700]])
    expect(by.get(2)!.map((x) => [x.expenseId, x.share, x.burdenUserId])).toEqual([
      [2, 500, 2],
      [2, 1000, null],
    ])
    expect(personalTotalOf(by.get(2)!)).toBe(500)
  })
})

describe('表 TR の上乗せ(表 TX の分を次の振込に足す)', () => {
  it('記録が無ければ上乗せの全部を足し、全部が一覧に出る', () => {
    const n = nextContribution('2026-11', 90000, [], [adv(1, 64000, '2026-11-23T00:00:00Z')], [ext(2, 64000, 38400, '2026-11-23T00:00:00Z')])
    expect(n).toMatchObject({ amount: 64400, carried: 0, advanceChange: 64000, extraChange: 38400 })
    expect(n.extras).toEqual([{ expenseId: 2, occurredOn: '2026-11-08', storeName: '店2', amount: 64000, share: 38400, personal: false }])
    sums(90000, n)
  })
  it('上乗せの列の無かった記録(extras_total = 0)の後は、その前の特別費も全部次に足す(2026-11-26 の移行)', () => {
    // 11 月分: 負担額 90,000 − 立て替え 73,170 = 16,830 を振り込んだ。特別費 294,816 の 6 割 = 176,890 を 12 月分に足す
    const payments = [pay('2026-11', 90000, 16830, 73170, '2026-11-26T09:53:32Z')]
    const advances = [adv(1, 73170, '2026-11-23T00:00:00Z')]
    const n = nextContribution('2026-12', 180000, payments, advances, [ext(2, 294816, 176890, '2026-11-23T00:00:00Z')])
    expect(n).toMatchObject({ amount: 356890, carried: 0, advanceChange: 0, extraChange: 176890 })
    // 一覧は前の記録の後に入れた・直したものだけ(額は上乗せの増減に入る)
    expect(n.extras).toEqual([])
    sums(180000, n)
  })
  it('記録したときの上乗せの和を引いた増減だけ足す。記録の内訳にも上乗せが出て、繰り越しとつながる', () => {
    const payments = [pay('2026-11', 1000, 1300, 0, '2026-11-25T00:00:00Z', 300)]
    const extras = [ext(1, 500, 300, '2026-11-10T00:00:00Z'), ext(2, 100, 60, '2026-12-01T00:00:00Z')]
    const n = nextContribution('2026-12', 1000, payments, [], extras)
    expect(n).toMatchObject({ amount: 1060, carried: 0, extraChange: 60 })
    expect(n.extras.map((x) => x.expenseId)).toEqual([2])
    const [r] = recordedContributions(payments, [], extras)
    expect(r).toMatchObject({ extraChange: 300, expected: 1300 })
    expect(r!.extras.map((x) => x.expenseId)).toEqual([1])
    // 少なく振り込めば差は繰り越しに入る
    const less = nextContribution('2026-12', 1000, [pay('2026-11', 1000, 1000, 0, '2026-11-25T00:00:00Z', 300)], [], extras)
    expect(less).toMatchObject({ amount: 1360, carried: 300, extraChange: 60 })
    sums(1000, less)
  })
})

describe('表 AB まだ振り込まれていない上乗せ(pendingExtraShares)', () => {
  const pay = (createdAt: string) => ({ month: '2026-11', due: 1, paid: 1, advancesTotal: 0, extrasTotal: 0, personalTotal: 0, createdAt })
  it('記録が無ければ全部。記録があれば、その時刻以後に入れた特別費だけ(記録の前に入れて後で直したものは数えない。境の同じ秒は後に数える)', () => {
    const xs = [ext(1, 100, 60, '2026-12-05T00:00:00Z', '2026-11-20T00:00:00Z'), ext(2, 200, 120, '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z'), ext(3, 300, 180, '2026-11-25T23:59:59Z', '2026-11-25T23:59:59Z')]
    expect(pendingExtraShares([], xs).map((x) => x.expenseId)).toEqual([1, 2, 3])
    expect(pendingExtraShares([pay('2026-11-26T00:00:00Z')], xs)).toEqual([{ expenseId: 2, share: 120 }])
  })
})
