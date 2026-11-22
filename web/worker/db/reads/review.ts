// 要確認の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§4.9
import { DIFF_SQL } from '../parts'

export type ChargeRow = {
  id: number
  used_on: string
  merchant: string
  card_user: string
  amount: number
  expense_id: number | null
  expense_origin: string | null
}

export type ReviewExpenseRow = {
  id: number
  spent_on: string
  store_name: string
  payment_method: string
  card_compatible: number
  statement_expected: number
  amount: number
  charge_count: number
  charge_total: number | null
  acked: number
  accepted_diff: number | null
}

/** 人の支出と、額・紐づいた明細データの数と和・片付けた印(結果の行は ReviewExpenseRow)。batch に入れる */
export function personExpensesForReviewStmt(db: D1Database) {
  return db.prepare(
    `SELECT e.id, e.spent_on, e.store_name, e.payment_method, pm.card_compatible, pm.statement_expected,
            (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
            (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS charge_count,
            (SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) AS charge_total,
            EXISTS (SELECT 1 FROM no_statement_acks WHERE expense_id = e.id) AS acked,
            (SELECT accepted_diff FROM diff_acks WHERE expense_id = e.id) AS accepted_diff
     FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
     WHERE e.origin = 'person'`,
  )
}

const SEARCH_DAYS = 31
const SEARCH_LIMIT = 20

/** 探して足す(§4.9): 明細データの利用日の前後 31 日の人の支出(拒否した組を除く)を、額の差・日付の差の小さい順に 20 件 */
export async function searchExpensesForCharge(db: D1Database, chargeId: number, usedOn: string, amount: number) {
  const { results } = await db
    .prepare(
      `SELECT e.id, e.spent_on, e.store_name, e.payment_method, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
       FROM expenses e
       WHERE e.origin = 'person' AND e.spent_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
         AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.card_charge_id = ? AND m.expense_id = e.id)
       ORDER BY abs(amount - ?), abs(julianday(e.spent_on) - julianday(?)), e.id
       LIMIT ${SEARCH_LIMIT}`,
    )
    .bind(usedOn, usedOn, chargeId, amount, usedOn)
    .all<{ id: number; spent_on: string; store_name: string; payment_method: string; amount: number }>()
  return results
}

/** 人の支出 1 件の日付と額 */
export async function personExpenseAmount(db: D1Database, id: number) {
  return db
    .prepare(`SELECT e.spent_on, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount FROM expenses e WHERE e.id = ? AND e.origin = 'person'`)
    .bind(id)
    .first<{ spent_on: string; amount: number }>()
}

/** 探して足す(§4.9): 支出の日付の前後 31 日の自由な明細データ(拒否した組を除く)を、額の差・日付の差の小さい順に 20 件 */
export async function searchChargesForExpense(db: D1Database, expenseId: number, spentOn: string, amount: number) {
  const { results } = await db
    .prepare(
      `SELECT id, used_on, merchant, card_user, amount FROM card_charges ch
       WHERE amount IS NOT NULL AND (expense_id IS NULL OR expense_origin = 'statement_purchase')
         AND used_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
         AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.card_charge_id = ch.id AND m.expense_id = ?)
       ORDER BY abs(amount - ?), abs(julianday(used_on) - julianday(?)), id
       LIMIT ${SEARCH_LIMIT}`,
    )
    .bind(spentOn, spentOn, expenseId, amount, spentOn)
    .all<ChargeRow>()
  return results
}

/** 支出 1 件の日付・カードと合うか・額・紐づいた明細データの数 */
export async function expenseForRelease(db: D1Database, id: number) {
  return db
    .prepare(
      `SELECT e.id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
              (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS n
       FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method WHERE e.id = ?`,
    )
    .bind(id)
    .first<{ id: number; spent_on: string; card_compatible: number; amount: number; n: number }>()
}

/** 紐づいていない人の支出の全部(日付の幅なし) */
export async function freePersonExpenses(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT e.id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
       FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
       WHERE e.origin = 'person' AND NOT EXISTS (SELECT 1 FROM card_charges c WHERE c.expense_id = e.id)`,
    )
    .all<{ id: number; spent_on: string; card_compatible: number; amount: number }>()
  return results
}

/** 人の支出 1 件の今の金額の差(紐づいた明細データが無ければ diff = null) */
export async function personExpenseDiff(db: D1Database, id: number) {
  return db.prepare(`SELECT ${DIFF_SQL} AS diff FROM expenses e WHERE e.id = ? AND e.origin = 'person'`).bind(id).first<{ diff: number | null }>()
}
