// 予算(budgets)。正本: docs/設計/データと照合.md §1.4
import { write } from './run'

/** 商品カテゴリの直し: retire = やめるを送った・kind = 送った種類(null = 送っていない) */
type BudgetChange = { retire: boolean; kind: string | null }

const CHANGES_KIND_OR_RETIRES = `EXISTS (
     SELECT 1 FROM item_categories WHERE id = ? AND ((? = 1 AND retired_at IS NULL) OR (? IS NOT NULL AND kind IS NOT ?)))`
const changeBinds = (itemCategoryId: number, change: BudgetChange) => [itemCategoryId, change.retire ? 1 : 0, change.kind, change.kind]

const deleteLaterBudgets = write(
  `DELETE FROM budgets WHERE category_id = ? AND from_month > ? AND ${CHANGES_KIND_OR_RETIRES}`,
  (itemCategoryId: number, fromMonth: string, change: BudgetChange) => [itemCategoryId, fromMonth, ...changeBinds(itemCategoryId, change)],
)

const insertNoBudget = write(
  `INSERT INTO budgets (category_id, from_month, amount)
   SELECT ?, ?, NULL WHERE ${CHANGES_KIND_OR_RETIRES}
   ON CONFLICT (category_id, from_month) DO UPDATE SET amount = NULL`,
  (itemCategoryId: number, fromMonth: string, change: BudgetChange) => [itemCategoryId, fromMonth, ...changeBinds(itemCategoryId, change)],
)

/**
 * 商品カテゴリをやめる・種類を変える直しの batch で、書き換える文の前に置く: 書く時に、今やめていなくて retire が真か、
 * kind(null = 種類を送っていない)が今の種類と違うときだけ、fromMonth から予算なしにする(データと照合 §4.11。
 * 口が読んだ状態でなく書く時の状態で決める = 読んだ後にほかの人が戻して予算を入れても、やめる直しが予算なしを書き損ねない)。
 * 先の月に入れた予算の行を消し(残すと、その月からやめた商品カテゴリに予算が戻る)、fromMonth に amount = NULL の行を書く(表 BC)
 */
export const clearBudgetOnChange = (itemCategoryId: number, fromMonth: string, change: BudgetChange) =>
  [deleteLaterBudgets(itemCategoryId, fromMonth, change), insertNoBudget(itemCategoryId, fromMonth, change)] as const

/**
 * ある月から効く額を入れる。null は「この月から予算なし」。書く時に商品カテゴリがやめていなくて、種類が kinds(変動費 = 表 M の monthly)のときだけ書く
 * (読んだ後にやめた・種類を変えたら 0 行 = 表 VR の VR27。やめる・種類を変える直しが書いた「予算なし」を古い画面の保存で戻さない)
 */
export const upsertBudget = write(
  `INSERT INTO budgets (category_id, from_month, amount)
   SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM item_categories WHERE id = ? AND retired_at IS NULL AND kind IN (SELECT value FROM json_each(?)))
   ON CONFLICT (category_id, from_month) DO UPDATE SET amount = excluded.amount`,
  (itemCategoryId: number, fromMonth: string, amount: number | null, kinds: readonly string[]) => [itemCategoryId, fromMonth, amount, itemCategoryId, JSON.stringify(kinds)],
)
