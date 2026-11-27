// 口座の内訳の計算(表 AB・表 AD)と、振込予定(receivableOf)。正本: docs/設計/データと照合.md §4.17・表 AB
import { describe, expect, it } from 'vitest'
import { aMonthLater, account, cardDebitOn, snapshotOf, weddingTotal, type SnapshotInput } from '../worker/domain/account'
import { receivableOf } from '../worker/domain/contributions'

const base = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({
  today: '2026-12-10',
  emergency: 0,
  cardExpenses: [],
  receivable: 0,
  pendingExtras: new Map(),
  weddingFund: [],
  weddingSpent: 0,
  reserved: 0,
  budgetRest: 0,
  fixed: 0,
  ...over,
})
let ids = 0
const card = (billingMonth: string, amount: number, extra = 0, wedding = 0, id = ++ids) => ({ id, billingMonth, amount, extra, wedding })

describe('表 AD 残高を入れたときの内訳', () => {
  it('引き落としの日は請求月の 27 日。土曜は月曜(+2)、日曜は月曜(+1)にずらす(祝日はずらさない)', () => {
    expect(cardDebitOn('2027-01')).toBe('2027-01-27') // 水曜
    expect(cardDebitOn('2026-11')).toBe('2026-11-27') // 金曜
    expect(cardDebitOn('2027-02')).toBe('2027-03-01') // 2/27 は土曜
    expect(cardDebitOn('2026-12')).toBe('2026-12-28') // 12/27 は日曜
  })
  it('引き落とし済みとみなすのは引き落としの日の翌日から(引き落としの日までは今月の支出)', () => {
    const cards = [card('2027-01', 10), card('2027-02', 100)]
    expect(snapshotOf(base({ cardExpenses: cards, today: '2027-01-26' })).cardUnbilled).toBe(110)
    expect(snapshotOf(base({ cardExpenses: cards, today: '2027-01-27' })).cardUnbilled).toBe(110)
    expect(snapshotOf(base({ cardExpenses: cards, today: '2027-01-28' })).cardUnbilled).toBe(100)
    // 2027-02 の請求は 3/1(月)にずれる: 3/1 は今月の支出、3/2 は済んだ
    const feb = [card('2027-02', 50)]
    expect(snapshotOf(base({ cardExpenses: feb, today: '2027-03-01' })).cardUnbilled).toBe(50)
    expect(snapshotOf(base({ cardExpenses: feb, today: '2027-03-02' })).cardUnbilled).toBe(0)
  })
  it('引き落とし前のカードの特別費は全部を今月の支出から除き、1 件ずつ、まだ振り込まれていない上乗せの分(その特別費の額まで)を振込予定からも除く(額との差 −1・0・1)', () => {
    const at = (pending: number) => snapshotOf(base({ cardExpenses: [card('2027-01', 5000, 300, 0, 1)], receivable: 1000, pendingExtras: new Map([[1, pending]]) }))
    expect(at(299)).toMatchObject({ cardUnbilled: 5000 - 300, receivable: 1000 - 299 })
    expect(at(300)).toMatchObject({ cardUnbilled: 5000 - 300, receivable: 1000 - 300 })
    expect(at(301)).toMatchObject({ cardUnbilled: 5000 - 300, receivable: 1000 - 300 })
    // 上乗せを振り込み済み・精算済み(まだの上乗せが 0)でも今月の支出から除き、振込予定は変えない
    expect(at(0)).toMatchObject({ cardUnbilled: 5000 - 300, receivable: 1000 })
    // ほかの支出(財布で払った特別費など)のまだの上乗せは、振込予定から除かない
    expect(snapshotOf(base({ cardExpenses: [card('2027-01', 5000, 300, 0, 1)], receivable: 1000, pendingExtras: new Map([[2, 10000]]) }))).toMatchObject({ cardUnbilled: 5000 - 300, receivable: 1000 })
  })
  it('引き落とし前のカードの特別費は今月の支出と振込予定から、結婚資金からは今月の支出から除き結婚資金に足す(引き落とし済みの分は除かない)', () => {
    const s = snapshotOf(
      base({
        cardExpenses: [card('2026-11', 1000, 100, 10, 7), card('2026-12', 5000, 300, 200, 8)],
        receivable: 50000,
        pendingExtras: new Map([
          [7, 100],
          [8, 300],
        ]),
        weddingFund: [{ fromMonth: '2026-11', amount: 10000 }],
        weddingSpent: 4000,
        reserved: 7000,
        budgetRest: 6000,
        fixed: 5000,
      }),
    )
    expect(s).toEqual({ emergency: 0, wedding: 20000 - 4000 + 200, fixed: 5000, cardUnbilled: 5000 - 300 - 200, receivable: 50000 - 300, reserved: 7000, budgetRest: 6000 })
  })
})

describe('固定費を数える最後の日', () => {
  it('残高を入れた日の 1 か月後の同じ日。その月に無い日は月末(うるう年を含む)', () => {
    expect(aMonthLater('2026-11-27')).toBe('2026-12-27')
    expect(aMonthLater('2026-12-15')).toBe('2027-01-15')
    expect(aMonthLater('2027-01-28')).toBe('2027-02-28')
    expect(aMonthLater('2027-01-31')).toBe('2027-02-28')
    expect(aMonthLater('2028-01-30')).toBe('2028-02-29')
    expect(aMonthLater('2027-03-31')).toBe('2027-04-30')
    expect(aMonthLater('2027-05-31')).toBe('2027-06-30')
    expect(aMonthLater('2027-07-31')).toBe('2027-08-31')
  })
})

describe('表 AB へそくり', () => {
  const s = { emergency: 0, wedding: 16000, fixed: 5000, cardUnbilled: 3000, receivable: 50000, reserved: 7000, budgetRest: 6000 }
  it('へそくり = 口座残高 − 結婚資金 − 固定費 − 今月の支出 + 振込予定 − 取り置き − 残り予算', () => {
    expect(account({ recordedOn: '2026-12-10', amount: 100000 }, s)).toEqual({
      balance: { recordedOn: '2026-12-10', amount: 100000 },
      ...s,
      hesokuri: 100000 - 16000 - 5000 - 3000 + 50000 - 7000 - 6000,
      weddingShortage: 0,
    })
  })
  it('AB4: もしもの時のお金は固めた額のまま口座残高から先に引き、結婚資金に足りない額も残高から除いて比べる(差 −1・0・1)。足りない額は結婚資金の額まで', () => {
    expect(snapshotOf(base({ emergency: 200000 })).emergency).toBe(200000)
    const e = { ...s, emergency: 200000 }
    expect(account({ recordedOn: '2026-12-10', amount: 300000 }, e).hesokuri).toBe(300000 - 200000 - 16000 - 5000 - 3000 + 50000 - 7000 - 6000)
    expect(account({ recordedOn: '2026-12-10', amount: 215999 }, e).weddingShortage).toBe(1)
    expect(account({ recordedOn: '2026-12-10', amount: 216000 }, e).weddingShortage).toBe(0)
    expect(account({ recordedOn: '2026-12-10', amount: 216001 }, e).weddingShortage).toBe(0)
    // 残高がもしもの時のお金より少なくても、結婚資金に足りない額は結婚資金の額(16,000)まで。結婚資金が 0 なら 0
    expect(account({ recordedOn: '2026-12-10', amount: 100000 }, e).weddingShortage).toBe(16000)
    expect(account({ recordedOn: '2026-12-10', amount: 100000 }, { ...e, wedding: 0 }).weddingShortage).toBe(0)
  })
  it('AB4: 結婚資金に足りない額(口座残高との差 −1・0・1)', () => {
    expect(account({ recordedOn: '2026-12-10', amount: 15999 }, s).weddingShortage).toBe(1)
    expect(account({ recordedOn: '2026-12-10', amount: 16000 }, s).weddingShortage).toBe(0)
    expect(account({ recordedOn: '2026-12-10', amount: 16001 }, s).weddingShortage).toBe(0)
  })
})

describe('結婚資金の月の額の計', () => {
  const fund = [
    { fromMonth: '2026-12', amount: 75000 },
    { fromMonth: '2027-03', amount: null },
    { fromMonth: '2027-05', amount: 50000 },
  ]
  it('最初の行の月から今月まで、月ごとに効く額を足す(なしの月は 0)。最初の行の前の月は 0', () => {
    expect(weddingTotal([], '2026-12')).toBe(0)
    expect(weddingTotal(fund, '2026-11')).toBe(0)
    expect(weddingTotal(fund, '2026-12')).toBe(75000)
    expect(weddingTotal(fund, '2027-02')).toBe(225000)
    expect(weddingTotal(fund, '2027-04')).toBe(225000)
    expect(weddingTotal([...fund].reverse(), '2027-05')).toBe(275000)
  })
})

describe('振込予定(表 AB の 1 人分)', () => {
  const amounts = [{ fromMonth: '2026-11', amount: 120000 }]
  it('次の振込が無ければ 0', () => {
    expect(receivableOf(null, amounts, '2026-12')).toBe(0)
  })
  it('次の月が今月より前なら、次の振込 + 次の月の翌月から今月までの負担額', () => {
    expect(receivableOf({ month: '2026-11', amount: 124000 }, amounts, '2026-12')).toBe(124000 + 120000)
  })
  it('次の月が今月なら次の振込のまま', () => {
    expect(receivableOf({ month: '2026-12', amount: 110000 }, amounts, '2026-12')).toBe(110000)
  })
  it('今月分を記録した後(次の月が来月)は、次の振込のうち負担額でない分(前の差・上乗せ・立て替え)だけ', () => {
    expect(receivableOf({ month: '2027-01', amount: 121000 }, amounts, '2026-12')).toBe(1000)
    expect(receivableOf({ month: '2027-01', amount: 119000 }, amounts, '2026-12')).toBe(-1000)
  })
})
