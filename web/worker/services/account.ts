// 口座の内訳(表 AB)を読む。ホームの口(routes/home.ts)が使う。計算は domain/account.ts
import { kindsWith } from '../../shared/kinds'
import { addDays, addMonths, jstDate } from '../../shared/dates'
import { latestHouseholdBalance } from '../db/asset_balances'
import { bankExpensesAfter, cardExpensesByBilling, carriedReserve, fixedAheadThisMonth, monthRestNotCarried, paymentTimes, spentOfKindsUntil } from '../db/reads/account'
import { weddingFundAmounts } from '../db/wedding_fund_amounts'
import { run } from '../db/run'
import { account } from '../domain/account'

/**
 * 今日(日本時間 today)の口座の内訳。残高の更新が無ければ null(AB1)。
 * receivable = 今月分までのまだ入っていない振込の和を読む関数(振込の画面と同じ表 TR の値。services どうしで読まないよう入口が渡す。残高があるときだけ呼ぶ)
 */
export async function readAccount(db: D1Database, today: string, receivable: () => Promise<number>) {
  const thisMonth = today.slice(0, 7)
  const [[balance]] = await run(db, latestHouseholdBalance())
  if (!balance) return null
  const from = balance.recorded_on
  const monthEnd = addDays(`${addMonths(thisMonth, 1)}-01`, -1)
  const [payments, bank, card, [wedding], [reserve], [rest], [fixed], fund] = await run(
    db,
    paymentTimes(),
    bankExpensesAfter(from),
    // 残高の更新の日より前に引き落とされた請求月は、残高に入っている
    cardExpensesByBilling(from.slice(0, 7)),
    spentOfKindsUntil(kindsWith('fromWedding'), today),
    carriedReserve(kindsWith('monthly'), thisMonth),
    monthRestNotCarried(kindsWith('monthly'), thisMonth),
    fixedAheadThisMonth(kindsWith('fixedLine'), from, monthEnd),
    weddingFundAmounts(),
  )
  return account({
    today,
    balance: { recordedOn: balance.recorded_on, amount: balance.amount },
    // 振込は記録した日(日本時間)に口座へ入ったとみなす
    paymentsAfter: payments.map((p) => ({ on: jstDate(new Date(p.created_at)), paid: p.paid })),
    bankExpenses: bank.map((e) => ({ on: e.occurred_on, amount: e.amount })),
    cardExpenses: card.map((e) => ({ billingMonth: e.billing_month, amount: e.amount })),
    receivable: await receivable(),
    weddingFund: fund.map((r) => ({ fromMonth: r.from_month, amount: r.amount })),
    weddingSpent: wedding!.amount,
    reserved: reserve!.reserved,
    monthRest: rest!.rest,
    fixedAhead: fixed!.amount,
  })
}
