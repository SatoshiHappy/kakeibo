// 予算(budgets)。正本: docs/設計/データと照合.md §1.4

/** ある月から予算なし(amount = NULL)にする。batch に入れる */
export function clearBudgetFromStmt(db: D1Database, categoryId: number, fromMonth: string) {
  return db
    .prepare(
      `INSERT INTO budgets (category_id, from_month, amount) VALUES (?, ?, NULL)
       ON CONFLICT (category_id, from_month) DO UPDATE SET amount = NULL`,
    )
    .bind(categoryId, fromMonth)
}

/** ある月から効く額を入れる。null は「この月から予算なし」 */
export async function upsertBudget(db: D1Database, categoryId: number, fromMonth: string, amount: number | null) {
  await db
    .prepare(
      `INSERT INTO budgets (category_id, from_month, amount) VALUES (?, ?, ?)
       ON CONFLICT (category_id, from_month) DO UPDATE SET amount = excluded.amount`,
    )
    .bind(categoryId, fromMonth, amount)
    .run()
}
