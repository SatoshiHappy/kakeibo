// 口座の内訳の計算(表 AB)と、振込の待ち(receivableOf)。正本: docs/設計/データと照合.md §4.17・表 AB
import { describe, expect, it } from 'vitest'
import { account, cardDebitOn, weddingTotal, type AccountInput } from '../worker/domain/account'
import { receivableOf } from '../worker/domain/contributions'

const base = (over: Partial<AccountInput> = {}): AccountInput => ({
  today: '2026-12-10',
  balance: { recordedOn: '2026-12-01', amount: 100000 },
  paymentsAfter: [],
  bankExpenses: [],
  cardExpenses: [],
  receivable: 0,
  weddingFund: [],
  weddingSpent: 0,
  reserved: 0,
  monthRest: 0,
  fixedAhead: 0,
  ...over,
})

describe('表 AB 口座の内訳', () => {
  it('AB1: 残高の更新が無ければ出さない', () => {
    expect(account(base({ balance: null }))).toBeNull()
  })
  it('残高の日の動きは残高に入っているとみなし、翌日から今日までの動きを足す(明日の分は足さない)', () => {
    const a = account(
      base({
        paymentsAfter: [
          { on: '2026-12-01', paid: 1 },
          { on: '2026-12-02', paid: 10 },
          { on: '2026-12-10', paid: 100 },
          { on: '2026-12-11', paid: 1000 },
        ],
        bankExpenses: [
          { on: '2026-12-01', amount: 2 },
          { on: '2026-12-02', amount: 20 },
          { on: '2026-12-10', amount: 200 },
          { on: '2026-12-11', amount: 2000 },
        ],
      }),
    )!
    expect(a.bankNow).toBe(100000 + 10 + 100 - 20 - 200)
  })
  it('カードは請求月の 27 日に口座から出る: 残高の日の後で今日までなら出た、今日より後なら引き落とし待ち、残高の日以前は残高に入っている', () => {
    expect(cardDebitOn('2026-12')).toBe('2026-12-27')
    const cards = [
      { billingMonth: '2026-11', amount: 1 }, // 11/27(残高の日の前)
      { billingMonth: '2026-12', amount: 10 },
      { billingMonth: '2027-01', amount: 100 },
    ]
    expect(account(base({ cardExpenses: cards }))).toMatchObject({ bankNow: 100000, cardUnbilled: 110 })
    expect(account(base({ cardExpenses: cards, today: '2026-12-26' }))).toMatchObject({ bankNow: 100000, cardUnbilled: 110 })
    expect(account(base({ cardExpenses: cards, today: '2026-12-27' }))).toMatchObject({ bankNow: 99990, cardUnbilled: 100 })
    // 残高の日が引き落としの日なら、その日の引き落としは残高に入っている
    expect(account(base({ cardExpenses: cards, today: '2026-12-28', balance: { recordedOn: '2026-12-27', amount: 5 } }))).toMatchObject({ bankNow: 5, cardUnbilled: 100 })
  })
  it('使える家計のお金 = 口座 − 引き落とし待ち + 振込の待ち。へそくり = 使える家計のお金 − 結婚資金 − 取り置き − 今月の分(今月の予算残 + これから出る固定費)', () => {
    const a = account(
      base({
        cardExpenses: [{ billingMonth: '2027-01', amount: 3000 }],
        receivable: 50000,
        weddingFund: [{ fromMonth: '2026-11', amount: 10000 }],
        weddingSpent: 4000,
        reserved: 7000,
        monthRest: 6000,
        fixedAhead: 5000,
      }),
    )!
    expect(a).toEqual({
      balance: { recordedOn: '2026-12-01', amount: 100000 },
      bankNow: 100000,
      cardUnbilled: 3000,
      receivable: 50000,
      available: 147000,
      wedding: 16000,
      reserved: 7000,
      thisMonth: 11000,
      hesokuri: 147000 - 16000 - 7000 - 11000,
      weddingShortage: 0,
    })
  })
  it('AB4: 結婚資金に足りない額(使える家計のお金との差 −1・0・1)', () => {
    const fund = [{ fromMonth: '2026-12', amount: 100000 }]
    expect(account(base({ weddingFund: fund, balance: { recordedOn: '2026-12-01', amount: 99999 } }))!.weddingShortage).toBe(1)
    expect(account(base({ weddingFund: fund, balance: { recordedOn: '2026-12-01', amount: 100000 } }))!.weddingShortage).toBe(0)
    expect(account(base({ weddingFund: fund, balance: { recordedOn: '2026-12-01', amount: 100001 } }))!.weddingShortage).toBe(0)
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

describe('振込の待ち(表 AB の 1 人分)', () => {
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
