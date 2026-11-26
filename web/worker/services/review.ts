// 確かめる一覧の項目(表 L)を読んで組む。一覧の口(routes/review.ts)とホームの件数(routes/home.ts)が使う。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L
import { addMonths } from '../../shared/dates'
import { originHas } from '../../shared/origins'
import { dayDiff, Matcher, type FreeExpense, type FreeRow } from '../domain/match'
import { allRejections } from '../db/match_rejections'
import { personExpensesForReview } from '../db/reads/review'
import { run, type RowOf } from '../db/run'
import { billingMonths } from '../db/statement_imports'
import { pricedStatementRows } from '../db/statement_rows'

type PresentedStatementRow = Pick<RowOf<typeof pricedStatementRows>, 'id' | 'occurred_on' | 'description' | 'card_user' | 'amount'>
type ExpenseRow = Pick<RowOf<typeof personExpensesForReview>, 'id' | 'occurred_on' | 'store_name' | 'payment_method' | 'amount'>

export const presentStatementRow = (c: PresentedStatementRow) => ({ id: c.id, occurredOn: c.occurred_on, description: c.description, cardUser: c.card_user, amount: c.amount })
const presentExpense = (e: ExpenseRow) => ({ id: e.id, occurredOn: e.occurred_on, storeName: e.store_name, paymentMethod: e.payment_method, amount: e.amount })

/** 取り込み済みの明細の期間: 取り込んだ請求月 M ごとに M の前の月(§3.0・J2) */
function coveredMonths(billingMonths: string[]) {
  return new Set(billingMonths.map((m) => addMonths(m, -1)))
}

/** 確かめる一覧の項目(表 L)。一覧の口と、ホームの件数(ホームの口)が使う */
export async function reviewItems(db: D1Database, w: number) {
  const [statementRows, expenses, rejectionRows, months] = await run(db, pricedStatementRows(), personExpensesForReview(), allRejections(), billingMonths())
  const rejections = rejectionRows.map((r) => ({ rowId: r.statement_row_id, expenseId: r.entry_id }))
  const covered = coveredMonths(months.map((m) => m.billing_month))

  const freeStatementRows = statementRows.filter((ch) => ch.entry_id === null || originHas(ch.entry_origin, 'standsForRow'))
  const freeRows: FreeRow[] = freeStatementRows.map((ch) => ({
    id: ch.id,
    occurredOn: ch.occurred_on,
    amount: ch.amount,
    unregisteredExpenseId: originHas(ch.entry_origin, 'standsForRow') ? ch.entry_id : null,
  }))
  const freeExpenseRows = expenses.filter((e) => e.charge_count === 0)
  const freeExpenses: FreeExpense[] = freeExpenseRows.map((e) => ({
    id: e.id,
    occurredOn: e.occurred_on,
    amount: e.amount,
    cardCompatible: e.card_compatible === 1,
  }))
  const matcher = new Matcher(freeRows, freeExpenses, rejections, w)
  const statementRowById = new Map(statementRows.map((ch) => [ch.id, ch]))
  const expenseById = new Map(expenses.map((e) => [e.id, e]))
  const rejected = new Set(rejections.map((r) => `${r.rowId}:${r.expenseId}`))

  const items: unknown[] = []
  // L1: 紐づけられていない行で候補がある(表 A-1 の 3〜6 行)
  for (const r of freeRows.filter((r) => r.unregisteredExpenseId === null)) {
    const cands = matcher.candidates(r)
    if (cands.length === 0) continue
    items.push({ type: 'row_candidates', statementRow: presentStatementRow(statementRowById.get(r.id)!), candidates: cands.map((p) => presentExpense(expenseById.get(p.id)!)) })
  }
  for (const p of freeExpenses) {
    const e = expenseById.get(p.id)!
    const cRows = matcher.candidateRows(p)
    const linkedRows = cRows.filter((r) => r.unregisteredExpenseId !== null)
    if (linkedRows.length > 0) {
      // L2: まとめる候補(表 A-2 の 1 行)
      items.push({ type: 'merge_candidates', expense: presentExpense(e), statementRows: linkedRows.map((r) => presentStatementRow(statementRowById.get(r.id)!)) })
      continue
    }
    if (cRows.length > 0) continue // 表 A-2 の 2 行: L1 の候補として出る
    if (!covered.has(p.occurredOn.slice(0, 7))) continue // 3 行: 明細がまだ来ていない
    if (e.statement_expected !== 1) continue // 6 行
    if (e.acked === 1) continue // 5 行
    // 4 行: 明細に無い。別の人の支出に紐づけられた似た行(E(P))があれば重複の疑いの印
    const similar = statementRows.filter(
      (ch) =>
        originHas(ch.entry_origin, 'byPerson') &&
        ch.entry_id !== p.id &&
        ch.amount === p.amount &&
        dayDiff(ch.occurred_on, p.occurredOn) <= w &&
        (ch.occurred_on === p.occurredOn || p.cardCompatible) &&
        !rejected.has(`${ch.id}:${p.id}`),
    )
    items.push({ type: 'no_statement', expense: presentExpense(e), duplicateSuspects: similar.map(presentStatementRow) })
  }
  // L4: 紐づけ済みの支出の差(表 A-3)
  for (const e of expenses.filter((e) => e.charge_count > 0)) {
    const diff = (e.charge_total ?? 0) - e.amount
    if (diff === 0 || e.accepted_diff === diff) continue
    items.push({
      type: 'diff',
      expense: presentExpense(e),
      diff,
      statementRows: statementRows.filter((ch) => ch.entry_id === e.id).map(presentStatementRow),
    })
  }
  return items
}
