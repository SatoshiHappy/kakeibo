// 支出の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.6・§4.8

export type ExpenseRow = {
  id: number
  origin: 'person' | 'statement_purchase' | 'statement_fee'
  receipt_id: number | null
  spent_on: string
  store_name: string
  payment_method: string
  registered_by: number
  registered_by_name: string
  amount: number
  charge_count: number
  charge_total: number | null
  updated_at: string
  recurring_id: number | null
  no_statement_acked: number
  accepted_diff: number | null
}

const EXPENSE_SELECT = `
  SELECT e.id, e.origin, e.receipt_id, e.spent_on, e.store_name, e.payment_method, e.registered_by, e.updated_at, e.recurring_id,
         u.display_name AS registered_by_name,
         (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount,
         (SELECT count(*) FROM card_charges WHERE expense_id = e.id) AS charge_count,
         (SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) AS charge_total,
         EXISTS (SELECT 1 FROM no_statement_acks WHERE expense_id = e.id) AS no_statement_acked,
         (SELECT accepted_diff FROM diff_acks WHERE expense_id = e.id) AS accepted_diff
  FROM expenses e JOIN users u ON u.id = e.registered_by`

/** 月の支出(新しい順)。結果の行は ExpenseRow。batch に入れる */
export function expensesInMonthStmt(db: D1Database, month: string) {
  return db.prepare(`${EXPENSE_SELECT} WHERE e.spent_on BETWEEN ? AND ? ORDER BY e.spent_on DESC, e.id DESC`).bind(`${month}-01`, `${month}-31`)
}

/** 月の支出の商品の商品カテゴリ(支出・並びの順)。batch に入れる */
export function itemCategoriesInMonthStmt(db: D1Database, month: string) {
  return db
    .prepare(
      `SELECT i.expense_id, i.category_id FROM items i JOIN expenses e ON e.id = i.expense_id
       WHERE e.spent_on BETWEEN ? AND ? ORDER BY i.expense_id, i.position`,
    )
    .bind(`${month}-01`, `${month}-31`)
}

/** 商品カテゴリと、決まった役目(未分類など)。一覧と確かめて保存の画面の口が使う。batch に入れる */
export function categoriesWithRoleStmt(db: D1Database) {
  return db.prepare(
    `SELECT c.id, c.name, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole
     FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  )
}

export async function expenseRow(db: D1Database, id: number) {
  return db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).bind(id).first<ExpenseRow>()
}

/** 保存の前のレシートの確かめ: 置けていない写真の数と、もう保存した支出の数 */
export async function receiptForSave(db: D1Database, receiptId: number) {
  return db
    .prepare(
      `SELECT r.id, (SELECT count(*) FROM receipt_images WHERE receipt_id = r.id AND stored_at IS NULL) AS unstored,
              (SELECT count(*) FROM expenses WHERE receipt_id = r.id) AS saved
       FROM receipts r WHERE r.id = ?`,
    )
    .bind(receiptId)
    .first<{ id: number; unstored: number; saved: number }>()
}
