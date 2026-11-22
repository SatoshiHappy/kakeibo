// 支出の商品(items)。正本: docs/設計/データと照合.md §1.6
import { z } from 'zod'
import { int, intOrNull, textOrNull } from './columns'
import { CHARGE_BY_KEY, EXPENSE_BY_KEY, chargeKeyBinds, type ChargeKey } from './parts'
import { read, write } from './run'

export type ItemInput = {
  name: string | null
  categoryId: number
  taxRate: number | null
  baseAmount: number
  stockItemId: number | null
  stockQuantity: number | null
}

/** 支出(鍵 expenseKey)の商品を入れる(amount は配った後の額) */
export const insertItem = write(
  `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
   VALUES (${EXPENSE_BY_KEY}, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (expenseKey: string, position: number, it: ItemInput, amount: number) => [
    expenseKey,
    position,
    it.name,
    it.categoryId,
    it.taxRate,
    it.baseAmount,
    amount,
    it.stockItemId,
    it.stockQuantity,
  ],
)

/** 支出 1 件の商品(詳しい形) */
export const itemsOfExpense = read(
  'SELECT position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items WHERE expense_id = ? ORDER BY position',
  z.strictObject({
    position: int,
    name: textOrNull,
    category_id: int,
    tax_rate: intOrNull,
    base_amount: int,
    amount: int,
    stock_item_id: intOrNull,
    stock_quantity: intOrNull,
  }),
  (expenseId: number) => [expenseId],
)

/** 支出に今付いている商品カテゴリと品物 */
export const itemRefsOfExpense = read(
  'SELECT category_id, stock_item_id FROM items WHERE expense_id = ?',
  z.strictObject({ category_id: int, stock_item_id: intOrNull }),
  (expenseId: number) => [expenseId],
)

export const itemCategory = read(
  'SELECT category_id FROM items WHERE expense_id = ? AND position = ?',
  z.strictObject({ category_id: int }),
  (expenseId: number, position: number) => [expenseId, position],
)

export const deleteItems = write('DELETE FROM items WHERE expense_id = ?', (expenseId: number) => [expenseId])

export const setItemCategory = write('UPDATE items SET category_id = ? WHERE expense_id = ? AND position = ?', (expenseId: number, position: number, categoryId: number) => [
  categoryId,
  expenseId,
  position,
])

/** 同じ batch で作った未登録の支出(鍵 expenseKey)に、明細データ r の額で未分類の商品を 1 つ入れる(支出があるときだけ) */
export const insertStatementItem = write(
  `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount)
   SELECT ${EXPENSE_BY_KEY}, 1, NULL, (SELECT category_id FROM system_categories WHERE role = 'uncategorized'), NULL, c.amount, c.amount
   FROM card_charges c WHERE c.id = ${CHARGE_BY_KEY} AND ${EXPENSE_BY_KEY} IS NOT NULL`,
  (expenseKey: string, r: ChargeKey) => [expenseKey, ...chargeKeyBinds(r), expenseKey],
)

/**
 * 同じ batch で入る手数料の支出(鍵 feeKey)の商品(表 F)。元の明細データ O = 手数料の明細データ r に額があれば r、
 * '-' なら同じ利用日・店・利用者で額のある明細データがちょうど 1 つのときだけそれ(F4・F5 は無し)。
 * 商品カテゴリ = O を紐づけた支出の商品で、額の合計が最も大きい商品カテゴリ(同じ額なら並び順、次に ID。§6 の J8)。
 * O が無い・紐づいていない・選んだ商品カテゴリがやめたものなら未分類
 */
export const insertFeeItem = write(
  `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount)
   VALUES (${EXPENSE_BY_KEY}, 1, NULL,
           COALESCE(
             (SELECT CASE WHEN c.retired_at IS NULL THEN i.category_id END FROM items i JOIN categories c ON c.id = i.category_id
              WHERE i.expense_id = (SELECT expense_id FROM card_charges WHERE id = (
                SELECT CASE WHEN r.amount IS NOT NULL THEN r.id ELSE
                  (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(o.id) END FROM card_charges o
                   WHERE o.used_on = r.used_on AND o.merchant = r.merchant AND o.card_user = r.card_user AND o.amount IS NOT NULL)
                END FROM card_charges r WHERE r.id = ${CHARGE_BY_KEY}))
              GROUP BY i.category_id ORDER BY SUM(i.amount) DESC, MIN(c.sort_order), i.category_id LIMIT 1),
             (SELECT category_id FROM system_categories WHERE role = 'uncategorized')),
           NULL, ?, ?)`,
  (feeKey: string, r: ChargeKey, fee: number) => [feeKey, ...chargeKeyBinds(r), fee, fee],
)

/** 繰り返し入力の支出(同じ batch で作る支出。鍵 expenseKey)の商品を 1 つ入れる */
export const insertRecurringItem = write(
  `INSERT INTO items (expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
   VALUES (${EXPENSE_BY_KEY}, 1, ?, ?, NULL, ?, ?, NULL, NULL)`,
  (expenseKey: string, name: string, categoryId: number, amount: number) => [expenseKey, name, categoryId, amount, amount],
)
