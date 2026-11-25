// 要確認の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§4.9
import { z } from 'zod'
import { flag, int, intOrNull, text } from '../columns'
import { ADVANCE_OWNER_SQL, AMOUNT_SQL, BY_PERSON_ORIGINS, DIFF_SQL, STANDS_FOR_ROW_ORIGINS } from '../parts'
import { read } from '../run'

/** 人の支出と、額・紐づいた明細データの数と和・片付けた印(立て替えは明細データの相手にしないので除く = 表 PF の PF7) */
export const personExpensesForReview = read(
  `SELECT e.id, e.occurred_on, e.store_name, e.payment_method, pm.card_compatible, pm.statement_expected,
          ${AMOUNT_SQL} AS amount,
          (SELECT count(*) FROM statement_rows WHERE entry_id = e.id) AS charge_count,
          (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) AS charge_total,
          EXISTS (SELECT 1 FROM no_statement_acks WHERE entry_id = e.id) AS acked,
          (SELECT accepted_diff FROM diff_acks WHERE entry_id = e.id) AS accepted_diff
   FROM entries e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND ${ADVANCE_OWNER_SQL} IS NULL`,
  z.strictObject({
    id: int,
    occurred_on: text,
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

/** 探して足す(§4.9): 明細データの利用日の前後 31 日の人の支出(拒否した組と立て替えを除く)を、額の差・日付の差の小さい順に 20 件 */
export const searchExpensesForStatementRow = read(
  `SELECT e.id, e.occurred_on, e.store_name, e.payment_method, ${AMOUNT_SQL} AS amount
   FROM entries e
   WHERE e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND e.occurred_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
     AND ${ADVANCE_OWNER_SQL} IS NULL
     AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.statement_row_id = ? AND m.entry_id = e.id)
   ORDER BY abs(amount - ?), abs(julianday(e.occurred_on) - julianday(?)), e.id
   LIMIT ${SEARCH_LIMIT}`,
  z.strictObject({ id: int, occurred_on: text, store_name: text, payment_method: text, amount: int }),
  (statementRowId: number, occurredOn: string, amount: number) => [occurredOn, occurredOn, statementRowId, amount, occurredOn],
)

/** 人の支出 1 件の日付と額(明細データを探す元。立て替えは明細データの相手にしないので読まない = 表 PF の PF7) */
export const personExpenseAmount = read(
  `SELECT e.occurred_on, ${AMOUNT_SQL} AS amount FROM entries e WHERE e.id = ? AND e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND ${ADVANCE_OWNER_SQL} IS NULL`,
  z.strictObject({ occurred_on: text, amount: int }),
  (id: number) => [id],
)

/** 探して足す(§4.9): 支出の日付の前後 31 日の自由な明細データ(拒否した組を除く)を、額の差・日付の差の小さい順に 20 件 */
export const searchStatementRowsForExpense = read(
  `SELECT id, occurred_on, description, card_user, amount FROM statement_rows ch
   WHERE amount IS NOT NULL AND (entry_id IS NULL OR entry_origin IN ${STANDS_FOR_ROW_ORIGINS})
     AND occurred_on BETWEEN date(?, '-${SEARCH_DAYS} days') AND date(?, '+${SEARCH_DAYS} days')
     AND NOT EXISTS (SELECT 1 FROM match_rejections m WHERE m.statement_row_id = ch.id AND m.entry_id = ?)
   ORDER BY abs(amount - ?), abs(julianday(occurred_on) - julianday(?)), id
   LIMIT ${SEARCH_LIMIT}`,
  z.strictObject({ id: int, occurred_on: text, description: text, card_user: text, amount: int }),
  (expenseId: number, occurredOn: string, amount: number) => [occurredOn, occurredOn, expenseId, amount, occurredOn],
)

/** 支出 1 件の自然な鍵・日付・カードと合うか・額・紐づいた明細データの数 */
export const expenseForRelease = read(
  `SELECT e.id, e.client_request_id, e.occurred_on, pm.card_compatible, ${AMOUNT_SQL} AS amount,
          (SELECT count(*) FROM statement_rows WHERE entry_id = e.id) AS n
   FROM entries e JOIN payment_methods pm ON pm.code = e.payment_method WHERE e.id = ? AND e.kind = 'expense'`,
  z.strictObject({ id: int, client_request_id: text, occurred_on: text, card_compatible: int, amount: int, n: int }),
  (id: number) => [id],
)

/** 紐づいていない人の支出の全部(日付の幅なし。立て替えを除く) */
export const freePersonExpenses = read(
  `SELECT e.id, e.occurred_on, pm.card_compatible, ${AMOUNT_SQL} AS amount
   FROM entries e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND ${ADVANCE_OWNER_SQL} IS NULL AND NOT EXISTS (SELECT 1 FROM statement_rows c WHERE c.entry_id = e.id)`,
  z.strictObject({ id: int, occurred_on: text, card_compatible: int, amount: int }),
)

/** 人の支出 1 件の今の金額の差(紐づいた明細データが無ければ diff = null) */
export const personExpenseDiff = read(
  `SELECT ${DIFF_SQL} AS diff FROM entries e WHERE e.id = ? AND e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS}`,
  z.strictObject({ diff: intOrNull }),
  (id: number) => [id],
)
