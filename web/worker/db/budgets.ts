// 予算(budgets)。正本: docs/設計/データと照合.md §1.4
import { write } from './run'

/** ある月から予算なし(amount = NULL)にする */
export const clearBudgetFrom = write(
  `INSERT INTO budgets (category_id, from_month, amount) VALUES (?, ?, NULL)
   ON CONFLICT (category_id, from_month) DO UPDATE SET amount = NULL`,
  (itemCategoryId: number, fromMonth: string) => [itemCategoryId, fromMonth],
)

/** ある月から効く額を入れる。null は「この月から予算なし」 */
export const upsertBudget = write(
  `INSERT INTO budgets (category_id, from_month, amount) VALUES (?, ?, ?)
   ON CONFLICT (category_id, from_month) DO UPDATE SET amount = excluded.amount`,
  (itemCategoryId: number, fromMonth: string, amount: number | null) => [itemCategoryId, fromMonth, amount],
)
