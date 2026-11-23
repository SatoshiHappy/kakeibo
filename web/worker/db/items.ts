// 支出の商品(items)。正本: docs/設計/データと照合.md §1.6
import { z } from 'zod'
import { int, intOrNull, textOrNull } from './columns'
import { AMOUNT_BY_CATEGORY_SQL, ENTRY_BY_KEY } from './parts'
import { read, write } from './run'

export type ItemInput = {
  name: string | null
  itemCategoryId: number
  taxRate: number | null
  baseAmount: number
  stockItemId: number | null
  stockQuantity: number | null
}

/** 支出(鍵 expenseKey)に入れる商品。amount は配った後の額 */
export type NewItem = Omit<ItemInput, 'itemCategoryId'> & {
  position: number
  amount: number
  /** null なら推定する: 手数料の支出(fee_row_id がある)なら元の明細データの支出の商品カテゴリ(表 F)、そうでなければ未分類 */
  itemCategoryId: number | null
}

/**
 * 支出(鍵 ?)の推定の商品カテゴリ。手数料の支出なら、その手数料の明細データの商品カテゴリ(表 F)。元の明細データ O = 手数料の明細データ r に額があれば r、
 * '-' なら同じ取り込み先・利用日・店・利用者で額のある明細データがちょうど 1 つのときだけそれ(F4・F5 は無し)。
 * 商品カテゴリ = O を紐づけた支出の商品で、額の合計が最も大きい商品カテゴリ(同じ額なら並び順、次に ID。§6 の J8)。
 * O が無い・紐づいていない・選んだ商品カテゴリがやめたもの・手数料の支出でない(fee_row_id が NULL)なら未分類
 */
const ESTIMATED_CATEGORY = `COALESCE(
  (SELECT CASE WHEN c.retired_at IS NULL THEN n.category_id END
   FROM (SELECT DISTINCT entry_id, category_id FROM items WHERE entry_id = (SELECT entry_id FROM statement_rows WHERE id = (
     SELECT CASE WHEN r.amount IS NOT NULL THEN r.id ELSE
       (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(o.id) END FROM statement_rows o
        WHERE o.source = r.source AND o.occurred_on = r.occurred_on AND o.description = r.description AND o.card_user IS r.card_user AND o.amount IS NOT NULL)
     END FROM statement_rows r WHERE r.id = (SELECT fee_row_id FROM entries WHERE id = ${ENTRY_BY_KEY})))) n
   JOIN item_categories c ON c.id = n.category_id
   ORDER BY ${AMOUNT_BY_CATEGORY_SQL} DESC, c.sort_order, n.category_id LIMIT 1),
  (SELECT category_id FROM system_categories WHERE role = 'uncategorized'))`

/**
 * 支出(鍵 expenseKey。同じ batch で前の文が入れたものも既にあるものも)に商品を入れる。4 つの出所が使う 1 つの文。
 * 支出が無ければ entry_id の NOT NULL で batch ごと断る(直す間にほかの端末が支出を消したとき。口は changed で返す)
 */
export const insertItem = write(
  `INSERT INTO items (entry_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
   VALUES (${ENTRY_BY_KEY}, ?, ?, COALESCE(?, ${ESTIMATED_CATEGORY}), ?, ?, ?, ?, ?)`,
  (expenseKey: string, it: NewItem) => [
    expenseKey,
    it.position,
    it.name,
    it.itemCategoryId,
    expenseKey,
    it.taxRate,
    it.baseAmount,
    it.amount,
    it.stockItemId,
    it.stockQuantity,
  ],
)

/** 支出 1 件の商品(詳しい形) */
export const itemsOfExpense = read(
  'SELECT position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items WHERE entry_id = ? ORDER BY position',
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
  'SELECT category_id, stock_item_id FROM items WHERE entry_id = ?',
  z.strictObject({ category_id: int, stock_item_id: intOrNull }),
  (expenseId: number) => [expenseId],
)

export const itemCategory = read(
  'SELECT category_id FROM items WHERE entry_id = ? AND position = ?',
  z.strictObject({ category_id: int }),
  (expenseId: number, position: number) => [expenseId, position],
)

export const deleteItems = write('DELETE FROM items WHERE entry_id = ?', (expenseId: number) => [expenseId])

export const setItemCategory = write('UPDATE items SET category_id = ? WHERE entry_id = ? AND position = ?', (expenseId: number, position: number, itemCategoryId: number) => [
  itemCategoryId,
  expenseId,
  position,
])
