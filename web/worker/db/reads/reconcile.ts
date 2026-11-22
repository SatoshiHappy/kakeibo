// 突き合わせの読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §3.0

/** 日付が [from, to] の紐づいていない人の支出と額。batch に入れる */
export function freeExpensesInRangeStmt(db: D1Database, from: string, to: string) {
  return db
    .prepare(
      `SELECT e.id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
       FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
       WHERE e.origin = 'person' AND e.spent_on BETWEEN ? AND ?
         AND NOT EXISTS (SELECT 1 FROM card_charges c WHERE c.expense_id = e.id)`,
    )
    .bind(from, to)
}

/** 利用日が [from, to] の明細データの「別の買い物」の組。batch に入れる */
export function rejectionsInRangeStmt(db: D1Database, from: string, to: string) {
  return db
    .prepare(
      `SELECT mr.card_charge_id, mr.expense_id FROM match_rejections mr
       JOIN card_charges c ON c.id = mr.card_charge_id WHERE c.used_on BETWEEN ? AND ?`,
    )
    .bind(from, to)
}
