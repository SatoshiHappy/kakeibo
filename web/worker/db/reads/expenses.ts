// 支出の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.6・§4.8
import { z } from 'zod'
import { flag, int, intOrNull, origin, text, textOrNull } from '../columns'
import { AMOUNT_SQL } from '../parts'
import { read } from '../run'

// 支出の行(未登録の支出・手数料の支出は登録者を持たないので、登録者の名前は空文字 = 段 7 まで応答の形を保つ)
const EXPENSE_SELECT = `
  SELECT e.id, e.origin, e.receipt_id, e.occurred_on, e.store_name, e.payment_method, e.from_asset_id, e.registered_by, e.updated_at, e.recurring_id,
         COALESCE(u.display_name, '') AS registered_by_name,
         ${AMOUNT_SQL} AS amount,
         (SELECT count(*) FROM statement_rows WHERE entry_id = e.id) AS charge_count,
         (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) AS charge_total,
         EXISTS (SELECT 1 FROM no_statement_acks WHERE entry_id = e.id) AS no_statement_acked,
         (SELECT accepted_diff FROM diff_acks WHERE entry_id = e.id) AS accepted_diff
  FROM entries e LEFT JOIN users u ON u.id = e.registered_by`

const expenseRowSchema = z.strictObject({
  id: int,
  origin,
  receipt_id: intOrNull,
  occurred_on: text,
  store_name: text,
  payment_method: text,
  from_asset_id: intOrNull,
  registered_by: intOrNull,
  updated_at: text,
  recurring_id: intOrNull,
  registered_by_name: text,
  amount: int,
  charge_count: int,
  charge_total: intOrNull,
  no_statement_acked: flag,
  accepted_diff: intOrNull,
})
export type ExpenseRow = z.output<typeof expenseRowSchema>

/** 月の支出(新しい順) */
export const expensesInMonth = read(`${EXPENSE_SELECT} WHERE e.kind = 'expense' AND e.occurred_on BETWEEN ? AND ? ORDER BY e.occurred_on DESC, e.id DESC`, expenseRowSchema, (month: string) => [
  `${month}-01`,
  `${month}-31`,
])

/** 月の支出の商品の商品カテゴリ(支出・並びの順) */
export const itemCategoriesInMonth = read(
  `SELECT i.entry_id, i.category_id FROM items i JOIN entries e ON e.id = i.entry_id
   WHERE e.occurred_on BETWEEN ? AND ? ORDER BY i.entry_id, i.position`,
  z.strictObject({ entry_id: int, category_id: int }),
  (month: string) => [`${month}-01`, `${month}-31`],
)

/** 商品カテゴリと、決まった役目(未分類など)。一覧・確かめて保存・商品カテゴリの画面の口が使う */
export const itemCategoriesWithRole = read(
  `SELECT c.id, c.name, c.sort_order AS sortOrder, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole
   FROM item_categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  z.strictObject({ id: int, name: text, sortOrder: int, kind: text, retired: flag, systemRole: textOrNull }),
)

export const expenseRow = read(`${EXPENSE_SELECT} WHERE e.id = ? AND e.kind = 'expense'`, expenseRowSchema, (id: number) => [id])

/** 保存の前のレシートの確かめ: 置けていない写真の数と、もう保存した支出の数 */
export const receiptForSave = read(
  `SELECT r.id, (SELECT count(*) FROM receipt_images WHERE receipt_id = r.id AND stored_at IS NULL) AS unstored,
          (SELECT count(*) FROM entries WHERE receipt_id = r.id) AS saved
   FROM receipts r WHERE r.id = ?`,
  z.strictObject({ id: int, unstored: int, saved: int }),
  (receiptId: number) => [receiptId],
)
