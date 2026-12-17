// 支出の商品(items)。正本: docs/設計/データと照合.md §1.6
import { z } from 'zod'
import { int, intOrNull, textOrNull } from './columns'
import { AMOUNT_BY_BURDEN_SQL, AMOUNT_BY_CATEGORY_SQL, ENTRY_BY_KEY } from './parts'
import { read, write } from './run'
import { BURDEN_CODES, DEFAULT_BURDEN, type BurdenCode } from '../../shared/burdens'

export type ItemInput = {
  name: string | null
  itemCategoryId: number
  taxRate: number | null
  baseAmount: number
}

/** 支出(鍵 expenseKey)に入れる商品。amount は配った後の額 */
export type NewItem = Omit<ItemInput, 'itemCategoryId'> & {
  position: number
  amount: number
  /** null なら推定する: 手数料の支出(fee_row_id がある)なら元の明細データの支出の商品カテゴリ(表 F)、そうでなければ未分類 */
  itemCategoryId: number | null
  /** 負担(表 BD)。null なら推定する: 手数料の支出なら元の明細データの支出の商品の負担と人(表 F)、そうでなければ家計費 */
  burden: BurdenCode | null
  /** 自費の人(burden が null なら推定の値を使うので null) */
  burdenUserId: number | null
}

/**
 * 支出(鍵 ?)の推定の商品カテゴリ。手数料の支出なら、その手数料の明細データの商品カテゴリ(表 F)。元の明細データ O = 手数料の明細データ r に額があれば r、
 * '-' なら同じ取り込み先・利用日・店・利用者で額のある明細データがちょうど 1 つのときだけそれ(F4・F5 は無し)。
 * 商品カテゴリ = O を紐づけた支出の商品で、額の合計が最も大きい商品カテゴリ(同じ額なら並び順、次に ID。§6 の J8)。
 * O が無い・紐づいていない・選んだ商品カテゴリがやめたもの・手数料の支出でない(fee_row_id が NULL)なら未分類
 */
/** 手数料の支出(鍵 ?)の元の明細データ O を紐づけた支出の id(表 F。O が無い・紐づいていない・手数料の支出でなければ NULL) */
const ORIGIN_EXPENSE = `(SELECT entry_id FROM statement_rows WHERE id = (
     SELECT CASE WHEN r.amount IS NOT NULL THEN r.id ELSE
       (SELECT CASE WHEN COUNT(*) = 1 THEN MAX(o.id) END FROM statement_rows o
        WHERE o.source = r.source AND o.occurred_on = r.occurred_on AND o.description = r.description AND o.card_user IS r.card_user AND o.amount IS NOT NULL)
     END FROM statement_rows r WHERE r.id = (SELECT fee_row_id FROM entries WHERE id = ${ENTRY_BY_KEY})))`

const ESTIMATED_CATEGORY = `COALESCE(
  (SELECT CASE WHEN c.retired_at IS NULL THEN n.category_id END
   FROM (SELECT DISTINCT entry_id, category_id FROM items WHERE entry_id = ${ORIGIN_EXPENSE}) n
   JOIN item_categories c ON c.id = n.category_id
   ORDER BY ${AMOUNT_BY_CATEGORY_SQL} DESC, c.sort_order, n.category_id LIMIT 1),
  (SELECT category_id FROM system_categories WHERE role = 'uncategorized'))`

/**
 * 手数料の支出(鍵 ?)の推定の負担の列 col(表 F の注・表 BD): O を紐づけた支出の商品のうち、額の和が最も大きい負担と人の組
 * (同じ額なら表 BD の行の順 = BURDEN_CODES、次に人の id が小さい方)。組が無ければ NULL(負担は家計費・人は NULL になる)
 */
const estimatedBurden = (col: 'burden' | 'burden_user_id') => `(SELECT g.${col}
   FROM (SELECT DISTINCT entry_id, burden, burden_user_id FROM items WHERE entry_id = ${ORIGIN_EXPENSE}) g
   ORDER BY ${AMOUNT_BY_BURDEN_SQL} DESC, ${BURDEN_ORDER_SQL}, g.burden_user_id LIMIT 1)`
const BURDEN_ORDER_SQL = `CASE g.burden ${BURDEN_CODES.map((b, i) => `WHEN '${b}' THEN ${i}`).join(' ')} END`

/**
 * 支出(鍵 expenseKey。同じ tx で前の文が入れたものも既にあるものも)に商品を入れる。4 つの出所が使う 1 つの文。
 * 支出が無ければ entry_id の NOT NULL で tx ごと断る(直す間にほかの端末が支出を消したとき。口は changed で返す)
 */
export const insertItem = write(
  `INSERT INTO items (entry_id, position, name, category_id, tax_rate, base_amount, amount, burden, burden_user_id)
   VALUES (${ENTRY_BY_KEY}, ?, ?, COALESCE(?, ${ESTIMATED_CATEGORY}), ?, ?, ?,
           COALESCE(?, ${estimatedBurden('burden')}, '${DEFAULT_BURDEN}'),
           CASE WHEN ? IS NULL THEN ${estimatedBurden('burden_user_id')} ELSE ? END)`,
  (expenseKey: string, it: NewItem) => [
    expenseKey,
    it.position,
    it.name,
    it.itemCategoryId,
    expenseKey,
    it.taxRate,
    it.baseAmount,
    it.amount,
    it.burden,
    expenseKey,
    it.burden,
    expenseKey,
    it.burdenUserId,
  ],
)

/** 支出 1 件の商品(詳しい形) */
export const itemsOfExpense = read(
  'SELECT position, name, category_id, burden, burden_user_id, tax_rate, base_amount, amount FROM items WHERE entry_id = ? ORDER BY position',
  z.strictObject({
    position: int,
    name: textOrNull,
    category_id: int,
    burden: z.enum(BURDEN_CODES),
    burden_user_id: intOrNull,
    tax_rate: intOrNull,
    base_amount: int,
    amount: int,
  }),
  (expenseId: number) => [expenseId],
)

/** 支出に今付いている商品カテゴリ */
export const itemRefsOfExpense = read(
  'SELECT category_id FROM items WHERE entry_id = ?',
  z.strictObject({ category_id: int }),
  (expenseId: number) => [expenseId],
)

export const itemCategory = read(
  'SELECT category_id FROM items WHERE entry_id = ? AND position = ?',
  z.strictObject({ category_id: int }),
  (expenseId: number, position: number) => [expenseId, position],
)

export const deleteItems = write('DELETE FROM items WHERE entry_id = ?', (expenseId: number) => [expenseId])

/** 商品カテゴリと負担を直す(負担が null なら今の負担と人のまま) */
export const setItemCategory = write(
  `UPDATE items SET category_id = ?, burden = COALESCE(?, burden), burden_user_id = CASE WHEN ? IS NULL THEN burden_user_id ELSE ? END
   WHERE entry_id = ? AND position = ?`,
  (expenseId: number, position: number, itemCategoryId: number, burden: { burden: BurdenCode; burdenUserId: number | null } | null) => [
    itemCategoryId,
    burden?.burden ?? null,
    burden?.burden ?? null,
    burden?.burdenUserId ?? null,
    expenseId,
    position,
  ],
)
