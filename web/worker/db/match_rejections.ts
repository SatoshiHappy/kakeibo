// 「別の買い物」の組(match_rejections)。正本: docs/設計/データと照合.md §1.10・§2.2

/** 全部の組(要確認)。batch に入れる */
export function allRejectionsStmt(db: D1Database) {
  return db.prepare('SELECT card_charge_id, expense_id FROM match_rejections')
}

/** 組を入れる(あれば何もしない)。batch に入れる */
export function insertRejectionStmt(db: D1Database, chargeId: number, expenseId: number, rejectedBy: number, at: string) {
  return db
    .prepare(
      `INSERT INTO match_rejections (card_charge_id, expense_id, rejected_by, rejected_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (card_charge_id, expense_id) DO NOTHING`,
    )
    .bind(chargeId, expenseId, rejectedBy, at)
}

export async function rejectedExpensesOf(db: D1Database, chargeId: number) {
  const { results } = await db.prepare('SELECT expense_id FROM match_rejections WHERE card_charge_id = ?').bind(chargeId).all<{ expense_id: number }>()
  return results
}
