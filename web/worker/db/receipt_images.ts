// レシートの写真(receipt_images)。正本: docs/設計/データと照合.md §1.7
import { receiptByRequestRef } from './ref'

export async function listImages(db: D1Database, receiptId: number) {
  const { results } = await db
    .prepare('SELECT position, r2_key, stored_at FROM receipt_images WHERE receipt_id = ? ORDER BY position')
    .bind(receiptId)
    .all<{ position: number; r2_key: string; stored_at: string | null }>()
  return results
}

/** 同じ batch で入るレシート(client_request_id で引く)の写真を入れる。batch に入れる */
export function insertImageStmt(db: D1Database, clientRequestId: string, position: number, r2Key: string, byteSize: number, at: string) {
  const receipt = receiptByRequestRef(clientRequestId)
  return db
    .prepare(
      `INSERT INTO receipt_images (receipt_id, position, r2_key, byte_size, created_at)
       VALUES (${receipt.sql}, ?, ?, ?, ?)`,
    )
    .bind(...receipt.binds, position, r2Key, byteSize, at)
}

/** R2 に置けた写真の時刻を入れる */
export async function markImageStored(db: D1Database, receiptId: number, position: number, at: string) {
  await db.prepare('UPDATE receipt_images SET stored_at = ? WHERE receipt_id = ? AND position = ?').bind(at, receiptId, position).run()
}

/** R2 に置けた写真の鍵。置けていなければ null */
export async function storedImageKey(db: D1Database, receiptId: number, position: number) {
  return db
    .prepare('SELECT r2_key FROM receipt_images WHERE receipt_id = ? AND position = ? AND stored_at IS NOT NULL')
    .bind(receiptId, position)
    .first<{ r2_key: string }>()
}
