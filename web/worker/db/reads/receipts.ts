// レシートの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.7・§4.6
import { z } from 'zod'
import { int, intOrNull, text, textOrNull } from '../columns'
import { read } from '../run'

/** 読み取りの状態(参照の表 ai_read_states と同じ値 = test/reference-codes.test.ts) */
export const aiStatus = z.enum(['waiting', 'read', 'failed'])

const receiptRowSchema = z.strictObject({
  id: int,
  client_request_id: text,
  uploaded_at: text,
  ai_status: aiStatus,
  ai_attempt: int,
  ai_requested_at: text,
  ai_result: textOrNull,
  ai_error_kind: textOrNull,
  ai_model: textOrNull,
  entry_id: intOrNull,
})
export type ReceiptRow = z.output<typeof receiptRowSchema>

/** レシート 1 枚と、それを指す支出 */
export const receiptRow = read(
  `SELECT r.id, r.client_request_id, r.uploaded_at, r.ai_status, r.ai_attempt, r.ai_requested_at, r.ai_result, r.ai_error_kind, r.ai_model, e.id AS entry_id
   FROM receipts r LEFT JOIN entries e ON e.receipt_id = r.id WHERE r.id = ?`,
  receiptRowSchema,
  (id: number) => [id],
)

/** 下書き(どの支出からも指されないレシート)の一覧。店名・印字の合計・写真の枚数を添える */
export const drafts = read(
  `SELECT r.id, r.uploaded_at, r.ai_status, r.ai_requested_at, r.ai_error_kind,
          json_extract(r.ai_result, '$.storeName') AS store_name,
          json_extract(r.ai_result, '$.printedTotal') AS printed_total,
          (SELECT COUNT(*) FROM receipt_images i WHERE i.receipt_id = r.id) AS image_count
   FROM receipts r
   WHERE NOT EXISTS (SELECT 1 FROM entries e WHERE e.receipt_id = r.id)
   ORDER BY r.uploaded_at DESC, r.id DESC`,
  z.strictObject({
    id: int,
    uploaded_at: text,
    ai_status: aiStatus,
    ai_requested_at: text,
    ai_error_kind: textOrNull,
    store_name: textOrNull,
    printed_total: z.number().nullable(),
    image_count: int,
  }),
)
