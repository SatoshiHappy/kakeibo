// へそくりの読み(ホーム §4.13・推移 §4.1)。正本: docs/設計/データと照合.md §4.13
import type { BudgetRow } from '../../domain/savings'

/** 種類が kinds の商品カテゴリの予算の行 */
export async function budgetsOfKinds(db: D1Database, kinds: string[]) {
  const { results } = await db
    .prepare('SELECT b.category_id AS categoryId, b.from_month AS fromMonth, b.amount FROM budgets b JOIN categories c ON c.id = b.category_id WHERE c.kind IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(kinds))
    .all<BudgetRow>()
  return results
}

/** 種類が kinds の商品の、月・種類ごとの額の和(thisMonth の終わりまで) */
export async function monthlySumsOfKinds(db: D1Database, kinds: string[], thisMonth: string) {
  const { results } = await db
    .prepare(
      `SELECT substr(e.spent_on, 1, 7) AS month, c.kind, SUM(i.amount) AS amount
       FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
       WHERE c.kind IN (SELECT value FROM json_each(?)) AND e.spent_on < date(?, '+1 month')
       GROUP BY month, c.kind`,
    )
    .bind(JSON.stringify(kinds), `${thisMonth}-01`)
    .all<{ month: string; kind: string; amount: number }>()
  return results
}
