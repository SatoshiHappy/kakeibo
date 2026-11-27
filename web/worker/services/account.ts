// 口座の内訳(表 AB・表 AD)を読む・固める。残高を入れる口(routes/account.ts)とホームの口(routes/home.ts)が使う。計算は domain/account.ts
import { kindsWith } from '../../shared/kinds'
import { addDays, addMonths } from '../../shared/dates'
import { insertAccountSnapshot } from '../db/account_snapshots'
import { insertHouseholdBalance } from '../db/asset_balances'
import { cardExpensesByBilling, carriedReserve, fixedAheadThisMonth, latestAccount, monthRestNotCarried, spentOfKindsUntil } from '../db/reads/account'
import { weddingFundAmounts } from '../db/wedding_fund_amounts'
import { emergencyFund } from '../db/emergency_fund'
import { run, type Write } from '../db/run'
import { account, snapshotOf } from '../domain/account'

/**
 * 表 AD の AD1: 今日(日本時間 today)の残高 amount を入れ、その時の内訳を固める書く文。
 * transfers = 今月分までのまだ入っていない振込の和(receivable)と、その中のまだ振り込まれていない特別費の上乗せ(pendingExtras = 支出の id ごとの全員の分の和)。
 * 振込の画面と同じ表 TR・表 TX の値(services どうしで読まないよう入口が渡す)
 */
export async function recordBalance(
  db: D1Database,
  today: string,
  amount: number,
  transfers: { receivable: number; pendingExtras: Map<number, number> },
  registeredBy: number,
  now: string,
): Promise<Write[]> {
  const thisMonth = today.slice(0, 7)
  const monthEnd = addDays(`${addMonths(thisMonth, 1)}-01`, -1)
  const [card, [wedding], [reserve], [rest], [fixed], fund, [emergency]] = await run(
    db,
    // 先々月以前の請求月は今日までに引き落とされている(先月の請求月は、27 日が土日で今月の 1 日にずれることがある。済んだかは snapshotOf が日で決める)
    cardExpensesByBilling(kindsWith('topUp'), kindsWith('fromWedding'), addMonths(thisMonth, -1)),
    spentOfKindsUntil(kindsWith('fromWedding'), today),
    carriedReserve(kindsWith('monthly'), thisMonth),
    monthRestNotCarried(kindsWith('monthly'), thisMonth),
    fixedAheadThisMonth(kindsWith('fixedLine'), monthEnd),
    weddingFundAmounts(),
    emergencyFund(),
  )
  const snapshot = snapshotOf({
    today,
    emergency: emergency?.amount ?? 0,
    cardExpenses: card.map((e) => ({ id: e.id, billingMonth: e.billing_month, amount: e.amount, extra: e.extra, wedding: e.wedding })),
    ...transfers,
    weddingFund: fund.map((r) => ({ fromMonth: r.from_month, amount: r.amount })),
    weddingSpent: wedding!.amount,
    reserved: reserve!.reserved,
    budgetRest: rest!.rest,
    fixed: fixed!.amount,
  })
  return [insertHouseholdBalance(today, amount, registeredBy, now), insertAccountSnapshot(snapshot, today, registeredBy, now)]
}

/** 表 AB: 内訳を固めた最も新しい残高の行。無ければ null(AB1) */
export async function readAccount(db: D1Database) {
  const [[r]] = await run(db, latestAccount())
  if (!r) return null
  return account(
    { recordedOn: r.recorded_on, amount: r.amount },
    { emergency: r.emergency, wedding: r.wedding, fixed: r.fixed, cardUnbilled: r.card_unbilled, receivable: r.receivable, reserved: r.reserved, budgetRest: r.budget_rest },
  )
}
