// レシートの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.7・§4.6

export type ReceiptRow = {
  id: number
  uploaded_by: number
  uploaded_at: string
  first_saved_at: string | null
  ai_status: 'waiting' | 'read' | 'failed'
  ai_attempt: number
  ai_requested_at: string
  ai_result: string | null
  ai_error_kind: string | null
  ai_model: string | null
  expense_id: number | null
}

/** レシート 1 枚と、それを指す支出 */
export async function receiptRow(db: D1Database, id: number) {
  return db.prepare(`SELECT r.*, e.id AS expense_id FROM receipts r LEFT JOIN expenses e ON e.receipt_id = r.id WHERE r.id = ?`).bind(id).first<ReceiptRow>()
}

/** 下書き(どの支出からも指されないレシート)の一覧。店名・印字の合計・写真の枚数を添える */
export async function listDrafts(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.uploaded_at, r.ai_status, r.ai_requested_at, r.ai_error_kind,
              json_extract(r.ai_result, '$.storeName') AS store_name,
              json_extract(r.ai_result, '$.printedTotal') AS printed_total,
              (SELECT COUNT(*) FROM receipt_images i WHERE i.receipt_id = r.id) AS image_count
       FROM receipts r
       WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_id = r.id)
       ORDER BY r.uploaded_at DESC, r.id DESC`,
    )
    .all<{
      id: number
      uploaded_at: string
      ai_status: ReceiptRow['ai_status']
      ai_requested_at: string
      ai_error_kind: string | null
      store_name: string | null
      printed_total: number | null
      image_count: number
    }>()
  return results
}
