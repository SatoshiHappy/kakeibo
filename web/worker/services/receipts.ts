// レシート(下書き)を API の応答の形にする・1 枚を読んで組む。レシートの API(routes/receipts.ts)と確かめて保存の画面の API(routes/expenseForm.ts)が使う。正本: docs/設計/データと照合.md §1.7・§4.7
import { aiResultOf, readDisplay } from '../domain/receipts'
import { imagesOf } from '../db/receipt_images'
import { receiptRow, type ReceiptRow } from '../db/reads/receipts'
import { all, first, type Db } from '../db/run'

export function presentReceipt(row: ReceiptRow, images: { position: number; stored_at: string | null }[], now: Date) {
  return {
    id: row.id,
    uploadedAt: row.uploaded_at,
    read: readDisplay(row.ai_status, row.ai_requested_at, now),
    errorKind: row.ai_error_kind,
    result: row.ai_result ? aiResultOf(row.ai_result) : null,
    model: row.ai_model,
    expenseId: row.entry_id,
    images: images.map((i) => ({ position: i.position, stored: i.stored_at !== null })),
  }
}

/** レシート 1 枚の詳しい形(`GET /api/receipts/:id` と確かめて保存の画面の口 §4.7)。無ければ null */
export async function receiptDetail(db: Db, id: number) {
  const row = await first(db, receiptRow(id))
  return row ? presentReceipt(row, await all(db, imagesOf(id)), new Date()) : null
}
