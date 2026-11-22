// 支出の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.6・§4.8
import { z } from 'zod'
import { flag, int, intOrNull, text, textOrNull } from '../columns'
import { read } from '../run'

const EXPENSE_SELECT = `
  SELECT e.id, e.origin, e.receipt_id, e.spent_on, e.store_name, e.payment_method, e.registered_by, e.updated_at, e.recurring_id,
         u.display_name AS registered_by_name,
         (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
         (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS charge_count,
         (SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) AS charge_total,
         EXISTS (SELECT 1 FROM no_statement_acks WHERE expense_id = e.id) AS no_statement_acked,
         (SELECT accepted_diff FROM diff_acks WHERE expense_id = e.id) AS accepted_diff
  FROM expenses e JOIN users u ON u.id = e.registered_by`

const expenseRowSchema = z.strictObject({
  id: int,
  origin: z.enum(['person', 'statement_purchase', 'statement_fee']),
  receipt_id: intOrNull,
  spent_on: text,
  store_name: text,
  payment_method: text,
  registered_by: int,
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
export const expensesInMonth = read(`${EXPENSE_SELECT} WHERE e.spent_on BETWEEN ? AND ? ORDER BY e.spent_on DESC, e.id DESC`, expenseRowSchema, (month: string) => [
  `${month}-01`,
  `${month}-31`,
])

/** 月の支出の商品の商品カテゴリ(支出・並びの順) */
export const itemCategoriesInMonth = read(
  `SELECT i.expense_id, i.category_id FROM items i JOIN expenses e ON e.id = i.expense_id
   WHERE e.spent_on BETWEEN ? AND ? ORDER BY i.expense_id, i.position`,
  z.strictObject({ expense_id: int, category_id: int }),
  (month: string) => [`${month}-01`, `${month}-31`],
)

/** 商品カテゴリと、決まった役目(未分類など)。一覧・確かめて保存・商品カテゴリの画面の口が使う */
export const categoriesWithRole = read(
  `SELECT c.id, c.name, c.sort_order AS sortOrder, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole
   FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  z.strictObject({ id: int, name: text, sortOrder: int, kind: text, retired: flag, systemRole: textOrNull }),
)

export const expenseRow = read(`${EXPENSE_SELECT} WHERE e.id = ?`, expenseRowSchema, (id: number) => [id])

/** 保存の前のレシートの確かめ: 置けていない写真の数と、もう保存した支出の数 */
export const receiptForSave = read(
  `SELECT r.id, (SELECT count(*) FROM receipt_images WHERE receipt_id = r.id AND stored_at IS NULL) AS unstored,
          (SELECT count(*) FROM expenses WHERE receipt_id = r.id) AS saved
   FROM receipts r WHERE r.id = ?`,
  z.strictObject({ id: int, unstored: int, saved: int }),
  (receiptId: number) => [receiptId],
)
