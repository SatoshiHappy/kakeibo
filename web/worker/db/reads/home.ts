// ホームの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.5

/** 下書き = どの支出からも指されないレシート(§1.0)の数 */
export async function draftCount(db: D1Database) {
  return db.prepare('SELECT count(*) AS n FROM receipts r WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_id = r.id)').first<{ n: number }>()
}
