// レシート(receipts)。正本: docs/設計/データと照合.md §1.7・§2.1

/** batch の中で同じ batch で入るレシートを指す式(? に client_request_id) */
export const RECEIPT_BY_REQUEST_SQL = '(SELECT id FROM receipts WHERE client_request_id = ?)'

export async function receiptIdByRequest(db: D1Database, clientRequestId: string) {
  return db.prepare('SELECT id FROM receipts WHERE client_request_id = ?').bind(clientRequestId).first<{ id: number }>()
}

/** 読み取り待ちのレシートを入れる。batch に入れる */
export function insertReceiptStmt(db: D1Database, clientRequestId: string, uploadedBy: number, at: string) {
  return db
    .prepare(
      `INSERT INTO receipts (client_request_id, uploaded_by, uploaded_at, ai_status, ai_attempt, ai_requested_at)
       VALUES (?, ?, ?, 'waiting', 1, ?)`,
    )
    .bind(clientRequestId, uploadedBy, at, at)
}

/** 初めて保存した時刻を入れる(入っていれば前の値を保つ)。batch に入れる */
export function markFirstSavedStmt(db: D1Database, id: number, at: string) {
  return db.prepare('UPDATE receipts SET first_saved_at = COALESCE(first_saved_at, ?) WHERE id = ?').bind(at, id)
}

/** 読み直し: 回 attempt のときだけ回を 1 増やして読み取り待ちに戻す。変えた行の数を返す */
export async function restartRead(db: D1Database, id: number, attempt: number, at: string) {
  const res = await db
    .prepare(
      `UPDATE receipts SET ai_status = 'waiting', ai_attempt = ai_attempt + 1, ai_requested_at = ?,
         ai_result = NULL, ai_error_kind = NULL
       WHERE id = ? AND ai_attempt = ?`,
    )
    .bind(at, id, attempt)
    .run()
  return res.meta.changes
}

/** 回 attempt の読み取り待ちのときだけ、読めた結果を書く */
export async function writeReadResult(db: D1Database, id: number, attempt: number, resultJson: string, model: string) {
  await db
    .prepare(
      `UPDATE receipts SET ai_status = 'read', ai_result = ?, ai_model = ?
       WHERE id = ? AND ai_attempt = ? AND ai_status = 'waiting'`,
    )
    .bind(resultJson, model, id, attempt)
    .run()
}

/** 回 attempt の読み取り待ちのときだけ、読めなかった種類を書く */
export async function writeReadFailure(db: D1Database, id: number, attempt: number, kind: string, model: string | null) {
  await db
    .prepare(
      `UPDATE receipts SET ai_status = 'failed', ai_error_kind = ?, ai_model = ?
       WHERE id = ? AND ai_attempt = ? AND ai_status = 'waiting'`,
    )
    .bind(kind, model, id, attempt)
    .run()
}

/** どの支出からも指されていないときだけ消す。消した行の数を返す */
export async function deleteUnsavedReceipt(db: D1Database, id: number) {
  const res = await db.prepare('DELETE FROM receipts WHERE id = ? AND NOT EXISTS (SELECT 1 FROM expenses WHERE receipt_id = ?)').bind(id, id).run()
  return res.meta.changes
}
