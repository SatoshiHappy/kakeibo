// 明細未検出の確認(no_statement_acks)。正本: docs/設計/データと照合.md 表 A-2

/** 確認済みにする(あれば何もしない)。支出が無ければ外部キーで投げる */
export async function insertNoStatementAck(db: D1Database, expenseId: number, ackedBy: number, at: string) {
  await db
    .prepare(`INSERT INTO no_statement_acks (expense_id, acked_by, acked_at) VALUES (?, ?, ?) ON CONFLICT (expense_id) DO NOTHING`)
    .bind(expenseId, ackedBy, at)
    .run()
}
