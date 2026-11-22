// 支出の商品(items)。正本: docs/設計/データと照合.md §1.6
import type { Ref } from './ref'

export type ItemInput = {
  name: string | null
  categoryId: number
  taxRate: number | null
  baseAmount: number
  stockItemId: number | null
  stockQuantity: number | null
}

/** 支出 expense の商品を入れる(amount は配った後の額)。batch に入れる */
export function insertItemStmt(db: D1Database, expense: Ref, position: number, it: ItemInput, amount: number) {
  return db
    .prepare(
      `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
       VALUES (${expense.sql}, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(...expense.binds, position, it.name, it.categoryId, it.taxRate, it.baseAmount, amount, it.stockItemId, it.stockQuantity)
}

/** 支出 1 件の商品(詳しい形)。batch に入れる */
export function itemsOfExpenseStmt(db: D1Database, expenseId: number) {
  return db
    .prepare('SELECT position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items WHERE expense_id = ? ORDER BY position')
    .bind(expenseId)
}

/** 支出に今付いている商品カテゴリと品物 */
export async function itemRefsOfExpense(db: D1Database, expenseId: number) {
  const { results } = await db
    .prepare('SELECT category_id, stock_item_id FROM items WHERE expense_id = ?')
    .bind(expenseId)
    .all<{ category_id: number; stock_item_id: number | null }>()
  return results
}

/** 支出に今付いている商品カテゴリ */
export async function itemCategoriesOfExpense(db: D1Database, expenseId: number) {
  const { results } = await db.prepare('SELECT category_id FROM items WHERE expense_id = ?').bind(expenseId).all<{ category_id: number }>()
  return results
}

export async function itemCategory(db: D1Database, expenseId: number, position: number) {
  return db.prepare('SELECT category_id FROM items WHERE expense_id = ? AND position = ?').bind(expenseId, position).first<{ category_id: number }>()
}

/** batch に入れる */
export function deleteItemsStmt(db: D1Database, expenseId: number) {
  return db.prepare('DELETE FROM items WHERE expense_id = ?').bind(expenseId)
}

/** batch に入れる */
export function setItemCategoryStmt(db: D1Database, expenseId: number, position: number, categoryId: number) {
  return db.prepare('UPDATE items SET category_id = ? WHERE expense_id = ? AND position = ?').bind(categoryId, expenseId, position)
}

/** 同じ batch で作った未登録の支出(鍵 e)に、明細データ r の額で未分類の商品を 1 つ入れる(e があるときだけ)。batch に入れる */
export function insertStatementItemStmt(db: D1Database, e: Ref, r: Ref) {
  return db
    .prepare(
      `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount)
       SELECT ${e.sql}, 1, NULL, (SELECT category_id FROM system_categories WHERE role = 'uncategorized'), NULL, c.amount, c.amount
       FROM card_charges c WHERE c.id = ${r.sql} AND ${e.sql} IS NOT NULL`,
    )
    .bind(...e.binds, ...r.binds, ...e.binds)
}

/**
 * 手数料の支出(鍵 feeKey)の商品。商品カテゴリ = 元の明細データ origin を紐づけた支出の商品で、額の合計が最も大きい商品カテゴリ(同じ額なら並び順、次に ID。§6 の J8)。
 * origin が無い・紐づいていない・選んだ商品カテゴリがやめたものなら未分類(表 F)。batch に入れる
 */
export function insertFeeItemStmt(db: D1Database, feeKey: string, origin: Ref, fee: number) {
  return db
    .prepare(
      `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount)
       VALUES ((SELECT id FROM expenses WHERE client_request_id = ?), 1, NULL,
               COALESCE(
                 (SELECT CASE WHEN c.retired_at IS NULL THEN i.category_id END FROM items i JOIN categories c ON c.id = i.category_id
                  WHERE i.expense_id = (SELECT expense_id FROM card_charges WHERE id = ${origin.sql})
                  GROUP BY i.category_id ORDER BY SUM(i.amount) DESC, MIN(c.sort_order), i.category_id LIMIT 1),
                 (SELECT category_id FROM system_categories WHERE role = 'uncategorized')),
               NULL, ?, ?)`,
    )
    .bind(feeKey, ...origin.binds, fee, fee)
}

/** 繰り返し入力の支出(同じ batch で作る支出 expense)の商品を 1 つ入れる。batch に入れる */
export function insertRecurringItemStmt(db: D1Database, expense: Ref, name: string, categoryId: number, amount: number) {
  return db
    .prepare(
      `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
       VALUES (${expense.sql}, 1, ?, ?, NULL, ?, ?, NULL, NULL)`,
    )
    .bind(...expense.binds, name, categoryId, amount, amount)
}
