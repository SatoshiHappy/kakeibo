// レシート(receipts)。正本: docs/設計/データと照合.md §1.7・§2.1
import { z } from 'zod'
import { int } from './columns'
import { read, write } from './run'

export const receiptIdByRequest = read('SELECT id FROM receipts WHERE client_request_id = ?', z.strictObject({ id: int }), (clientRequestId: string) => [
  clientRequestId,
])

/** 読み取り待ちのレシートを入れる */
export const insertReceipt = write(
  `INSERT INTO receipts (client_request_id, uploaded_by, uploaded_at, ai_status, ai_attempt, ai_requested_at)
   VALUES (?, ?, ?, 'waiting', 1, ?)`,
  (clientRequestId: string, uploadedBy: number, at: string) => [clientRequestId, uploadedBy, at, at],
)

/** 初めて保存した時刻を入れる(入っていれば前の値を保つ) */
export const markFirstSaved = write('UPDATE receipts SET first_saved_at = COALESCE(first_saved_at, ?) WHERE id = ?', (id: number, at: string) => [at, id])

/** 読み直し: 回 attempt のときだけ回を 1 増やして読み取り待ちに戻す */
export const restartRead = write(
  `UPDATE receipts SET ai_status = 'waiting', ai_attempt = ai_attempt + 1, ai_requested_at = ?,
     ai_result = NULL, ai_error_kind = NULL
   WHERE id = ? AND ai_attempt = ?`,
  (id: number, attempt: number, at: string) => [at, id, attempt],
)

/** 回 attempt の読み取り待ちのときだけ、読めた結果を書く */
export const writeReadResult = write(
  `UPDATE receipts SET ai_status = 'read', ai_result = ?, ai_model = ?
   WHERE id = ? AND ai_attempt = ? AND ai_status = 'waiting'`,
  (id: number, attempt: number, resultJson: string, model: string) => [resultJson, model, id, attempt],
)

/** 回 attempt の読み取り待ちのときだけ、読めなかった種類を書く */
export const writeReadFailure = write(
  `UPDATE receipts SET ai_status = 'failed', ai_error_kind = ?, ai_model = ?
   WHERE id = ? AND ai_attempt = ? AND ai_status = 'waiting'`,
  (id: number, attempt: number, kind: string, model: string) => [kind, model, id, attempt],
)

/** どの支出からも指されていないときだけ消す */
export const deleteUnsavedReceipt = write('DELETE FROM receipts WHERE id = ? AND NOT EXISTS (SELECT 1 FROM expenses WHERE receipt_id = ?)', (id: number) => [id, id])
