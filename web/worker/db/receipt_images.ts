// レシートの写真(receipt_images)。正本: docs/設計/データと照合.md §1.7
import { z } from 'zod'
import { int, text, textOrNull } from './columns'
import { RECEIPT_BY_KEY } from './parts'
import { read, write } from './run'

export const imagesOf = read(
  'SELECT position, r2_key, stored_at FROM receipt_images WHERE receipt_id = ? ORDER BY position',
  z.strictObject({ position: int, r2_key: text, stored_at: textOrNull }),
  (receiptId: number) => [receiptId],
)

/** 同じ batch で入るレシート(client_request_id で引く)の写真を入れる */
export const insertImage = write(
  `INSERT INTO receipt_images (receipt_id, position, r2_key, byte_size, created_at)
   VALUES (${RECEIPT_BY_KEY}, ?, ?, ?, ?)`,
  (clientRequestId: string, position: number, r2Key: string, byteSize: number, at: string) => [clientRequestId, position, r2Key, byteSize, at],
)

/**
 * R2 に置けた写真の時刻を入れる。写真の行は自然なキー r2_key(送信ごとに作る UUID = 置いた画像そのもの)で指す
 * (置くのを待つ間に下書きが捨てられた・作り直されたら 0 行。基盤 §9.2 の R3)
 */
export const markImageStored = write('UPDATE receipt_images SET stored_at = ? WHERE r2_key = ?', (r2Key: string, at: string) => [at, r2Key])

/** R2 に置けた写真の鍵(置けていなければ 0 行) */
export const storedImageKey = read(
  'SELECT r2_key FROM receipt_images WHERE receipt_id = ? AND position = ? AND stored_at IS NOT NULL',
  z.strictObject({ r2_key: text }),
  (receiptId: number, position: number) => [receiptId, position],
)
