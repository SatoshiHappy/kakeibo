// 商品カテゴリ・予算・集計の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.3・§4.1・§4.2・§4.4・§4.11

export async function listCategoriesWithRole(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.name, c.sort_order AS sortOrder, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole
       FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
    )
    .all<{ id: number; name: string; sortOrder: number; kind: string; retired: number; systemRole: string | null }>()
  return results
}

/** 商品カテゴリと、month に効く予算 */
export async function listCategoryPrefs(db: D1Database, month: string) {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.name, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole,
              (SELECT b.amount FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ? ORDER BY b.from_month DESC LIMIT 1) AS budget
       FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
    )
    .bind(month)
    .all<{ id: number; name: string; kind: string; retired: number; systemRole: string | null; budget: number | null }>()
  return results
}

/** 全部の商品カテゴリの、期間 [start, start の months か月後)(range が null なら通算)の額。budgetMonth を渡せばその月に効く予算も付ける */
export async function categoryAmountRows(db: D1Database, range: { start: string; months: 1 | 12 } | null, budgetMonth: string | null) {
  const { results } = await db
    .prepare(
      `WITH spent AS (
         SELECT i.category_id, SUM(i.amount) AS total
         FROM items i JOIN expenses e ON e.id = i.expense_id
         ${range ? `WHERE e.spent_on >= ? AND e.spent_on < date(?, '+${range.months} month')` : ''}
         GROUP BY i.category_id
       )
       SELECT c.id AS categoryId, c.name, c.kind, c.retired_at IS NOT NULL AS retired, COALESCE(spent.total, 0) AS amount
              ${budgetMonth ? ', (SELECT b.amount FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ? ORDER BY b.from_month DESC LIMIT 1) AS budget' : ''}
       FROM categories c LEFT JOIN spent ON spent.category_id = c.id
       ORDER BY c.sort_order, c.id`,
    )
    .bind(...(range ? [range.start, range.start] : []), ...(budgetMonth ? [budgetMonth] : []))
    .all<{ categoryId: number; name: string; kind: string; retired: number; amount: number; budget?: number | null }>()
  return results
}

/** 月 [from, to] の、月・商品カテゴリごとの額の和 */
export async function trendPoints(db: D1Database, from: string, to: string) {
  const { results } = await db
    .prepare(
      `SELECT substr(e.spent_on, 1, 7) AS month, i.category_id AS categoryId, c.kind, SUM(i.amount) AS amount
       FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
       WHERE e.spent_on >= ? AND e.spent_on < date(?, '+1 month')
       GROUP BY month, i.category_id ORDER BY month, i.category_id`,
    )
    .bind(`${from}-01`, `${to}-01`)
    .all<{ month: string; categoryId: number; kind: string; amount: number }>()
  return results
}
