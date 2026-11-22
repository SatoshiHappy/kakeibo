// 要確認の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§4.9
import { z } from 'zod'
import { flag, int, intOrNull, text } from '../columns'
import { DIFF_SQL } from '../parts'
import { read } from '../run'

/** 人の支出と、額・紐づいた明細データの数と和・片付けた印 */
export const personExpensesForReview = read(
  `SELECT e.id, e.spent_on, e.store_name, e.payment_method, pm.card_compatible, pm.statement_expected,
          (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
          (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS charge_count,
          (SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) AS charge_total,
          EXISTS (SELECT 1 FROM no_statement_acks WHERE expense_id = e.id) AS acked,
          (SELECT accepted_diff FROM diff_acks WHERE expense_id = e.id) AS accepted_diff
   FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.origin = 'person'`,
  z.strictObject({
    id: int,
    spent_on: text,
    store_name: text,
    payment_method: text,
    card_compatible: int,
    statement_expected: int,
    amount: int,
    charge_count: int,
    charge_total: intOrNull,
    acked: flag,
    accepted_diff: intOrNull,
  }),
)

const SEARCH_DAYS = 31
const SEARCH_LIMIT = 20

/** 探して足す(§4.9): 明細データの利用日の前後 31 日の人の支出(拒否した組を除く)を、額の差・日付の差の小さい順に 20 件 */
export const searchExpensesForCharge = read(
  `SELECT e.id, e.spent_on, e.store_name, e.payment_method, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
   FROM expenses e
   WHERE e.origin = 'person' AND e.spent_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
     AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.card_charge_id = ? AND m.expense_id = e.id)
   ORDER BY abs(amount - ?), abs(julianday(e.spent_on) - julianday(?)), e.id
   LIMIT ${SEARCH_LIMIT}`,
  z.strictObject({ id: int, spent_on: text, store_name: text, payment_method: text, amount: int }),
  (chargeId: number, usedOn: string, amount: number) => [usedOn, usedOn, chargeId, amount, usedOn],
)

/** 人の支出 1 件の日付と額 */
export const personExpenseAmount = read(
  `SELECT e.spent_on, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount FROM expenses e WHERE e.id = ? AND e.origin = 'person'`,
  z.strictObject({ spent_on: text, amount: int }),
  (id: number) => [id],
)

/** 探して足す(§4.9): 支出の日付の前後 31 日の自由な明細データ(拒否した組を除く)を、額の差・日付の差の小さい順に 20 件 */
export const searchChargesForExpense = read(
  `SELECT id, used_on, merchant, card_user, amount FROM card_charges ch
   WHERE amount IS NOT NULL AND (expense_id IS NULL OR expense_origin = 'statement_purchase')
     AND used_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
     AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.card_charge_id = ch.id AND m.expense_id = ?)
   ORDER BY abs(amount - ?), abs(julianday(used_on) - julianday(?)), id
   LIMIT ${SEARCH_LIMIT}`,
  z.strictObject({ id: int, used_on: text, merchant: text, card_user: text, amount: int }),
  (expenseId: number, spentOn: string, amount: number) => [spentOn, spentOn, expenseId, amount, spentOn],
)

/** 支出 1 件の自然な鍵・日付・カードと合うか・額・紐づいた明細データの数 */
export const expenseForRelease = read(
  `SELECT e.id, e.client_request_id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
          (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS n
   FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method WHERE e.id = ?`,
  z.strictObject({ id: int, client_request_id: text, spent_on: text, card_compatible: int, amount: int, n: int }),
  (id: number) => [id],
)

/** 紐づいていない人の支出の全部(日付の幅なし) */
export const freePersonExpenses = read(
  `SELECT e.id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
   FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.origin = 'person' AND NOT EXISTS (SELECT 1 FROM card_charges c WHERE c.expense_id = e.id)`,
  z.strictObject({ id: int, spent_on: text, card_compatible: int, amount: int }),
)

/** 人の支出 1 件の今の金額の差(紐づいた明細データが無ければ diff = null) */
export const personExpenseDiff = read(
  `SELECT ${DIFF_SQL} AS diff FROM expenses e WHERE e.id = ? AND e.origin = 'person'`,
  z.strictObject({ diff: intOrNull }),
  (id: number) => [id],
)
