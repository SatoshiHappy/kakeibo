// 突き合わせの読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §3.0
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { AMOUNT_SQL } from '../parts'
import { read } from '../run'

/** 日付が [from, to] の紐づいていない人の支出と額。書く文が自然な鍵で指すので、鍵の列も読む */
export const freeExpensesInRange = read(
  `SELECT e.id, e.client_request_id, e.spent_on, pm.card_compatible, ${AMOUNT_SQL} AS amount
   FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.origin = 'person' AND e.spent_on BETWEEN ? AND ?
     AND NOT EXISTS (SELECT 1 FROM card_charges c WHERE c.expense_id = e.id)`,
  z.strictObject({ id: int, client_request_id: text, spent_on: text, card_compatible: int, amount: int }),
  (from: string, to: string) => [from, to],
)

/** 利用日が [from, to] の明細データの「別の買い物」の組 */
export const rejectionsInRange = read(
  `SELECT mr.card_charge_id, mr.expense_id FROM match_rejections mr
   JOIN card_charges c ON c.id = mr.card_charge_id WHERE c.used_on BETWEEN ? AND ?`,
  z.strictObject({ card_charge_id: int, expense_id: int }),
  (from: string, to: string) => [from, to],
)

/**
 * 突き合わせに掛ける明細データ: 利用日が [from, to] の額のある明細データのうち、自由なもの(紐づいていない・未登録の支出)と、
 * 同じ batch で自由になるもの。書く文が自然な鍵で指すので鍵の列も、未登録の支出を作るので取り込んだ人も読む
 */
export const reconcileRows = read(
  `SELECT id, billing_month, used_on, merchant, card_user, amount_cell, ordinal, amount,
          CASE WHEN expense_origin = 'statement_purchase' THEN expense_id END AS statement_expense_id,
          (SELECT imported_by FROM statement_imports WHERE id = card_charges.import_id) AS imported_by
   FROM card_charges
   WHERE amount IS NOT NULL AND used_on BETWEEN ? AND ?
     AND (expense_id IS NULL OR expense_origin = 'statement_purchase' OR expense_id = ?
          OR id IN (SELECT value FROM json_each(?)))`,
  z.strictObject({
    id: int,
    billing_month: text,
    used_on: text,
    merchant: text,
    card_user: text,
    amount_cell: text,
    ordinal: int,
    amount: int,
    statement_expense_id: intOrNull,
    imported_by: int,
  }),
  (from: string, to: string, removedExpenseId: number, freedRowIds: number[]) => [from, to, removedExpenseId, JSON.stringify(freedRowIds)],
)
