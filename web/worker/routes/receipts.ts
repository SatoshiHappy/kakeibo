// レシート(下書き)の口。正本: docs/設計/データと照合.md §1.7・§2.1・表 R
import { clientRequestId as clientRequestIdSchema } from '../../shared/contracts/common'
import { kindsWith } from '../../shared/kinds'
import { Hono } from 'hono'
import { readReceipt } from '../ai/reader'
import { nowIso } from '../time'
import type { AppEnv } from '../types'
import { activeItemCategoriesExceptKinds } from '../db/item_categories'
import { imagesOf, insertImage, markImageStored, storedImageKey } from '../db/receipt_images'
import { deleteUnsavedReceipt, insertReceipt, receiptIdByRequest, restartRead, writeReadFailure, writeReadResult } from '../db/receipts'
import { drafts, receiptRow, type ReceiptRow } from '../db/reads/receipts'
import { all, first, run } from '../db/run'
import { activeStockItems } from '../db/stock_items'
import { readForm } from '../form'

export const READ_TIMEOUT_SECONDS = 5 * 60
const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 10 * 1024 * 1024 // Claude API の 1 枚の上限(基盤 §4)

export type ReadDisplay = 'reading' | 'timed_out' | 'read' | 'failed'

/** 表 R: 読み取りの状態の表示。5 分以下は読み取り中、5 分を超えると時間切れ。 */
export function readDisplay(status: ReceiptRow['ai_status'], requestedAt: string, now: Date): ReadDisplay {
  if (status === 'read') return 'read'
  if (status === 'failed') return 'failed'
  const elapsed = (now.getTime() - Date.parse(requestedAt)) / 1000
  return elapsed > READ_TIMEOUT_SECONDS ? 'timed_out' : 'reading'
}

/** 保存した AI の読み取りを今の口の名前にする(段 7 の前に読んだものは、商品の商品カテゴリが `categoryId`。保存した値は書き換えない) */
export function aiResultOf(text: string) {
  const r = JSON.parse(text) as { items?: unknown }
  if (!Array.isArray(r.items)) return r // 商品の無い形は契約の検査に任せる(500 で止まり、記録に残る)
  return { ...r, items: (r.items as Record<string, unknown>[]).map(({ categoryId, ...it }) => ('itemCategoryId' in it ? it : { ...it, itemCategoryId: categoryId })) }
}

function present(row: ReceiptRow, images: { position: number; stored_at: string | null }[], now: Date) {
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

export const receipts = new Hono<AppEnv>()

// 画像を送る: 先に D1 に行を入れ、次に R2 に置き、置けた画像ごとに stored_at を入れる(§1.7 の置く順)
receipts.post('/', async (c) => {
  const { clientRequestId, images: sent } = readForm('POST /api/receipts', await c.req.formData())
  const files = sent.filter((f): f is File => f instanceof File)
  if (typeof clientRequestId !== 'string' || !clientRequestIdSchema.safeParse(clientRequestId).success)
    return c.json({ error: 'invalid_request_id' }, 400)
  if (files.length === 0 || files.length > MAX_IMAGES) return c.json({ error: 'invalid_image_count' }, 400)
  if (files.some((f) => f.type !== 'image/jpeg')) return c.json({ error: 'jpeg_only' }, 400)
  if (files.some((f) => f.size === 0 || f.size > MAX_IMAGE_BYTES)) return c.json({ error: 'invalid_image_size' }, 400)

  const db = c.var.db
  const user = c.get('user')
  const now = nowIso()
  const existing = await first(db, receiptIdByRequest(clientRequestId))

  if (!existing) {
    await run(
      db,
      insertReceipt(clientRequestId, user.id, now),
      ...files.map((f, i) => insertImage(clientRequestId, i + 1, `receipts/${crypto.randomUUID()}.jpg`, f.size, now)),
    )
  }

  const receipt = await first(db, receiptIdByRequest(clientRequestId))
  const images = await all(db, imagesOf(receipt!.id))
  if (images.length !== files.length) return c.json({ error: 'image_count_mismatch' }, 409)

  // 送り直しのときは、まだ置けていない画像だけを置く
  for (const img of images) {
    if (img.stored_at !== null) continue
    const file = files[img.position - 1]
    await c.env.RECEIPTS.put(img.r2_key, await file.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } })
    await run(db, markImageStored(receipt!.id, img.position, nowIso()))
  }
  return c.json({ id: receipt!.id }, existing ? 200 : 201)
})

receipts.get('/', async (c) => {
  // 下書き(どの支出からも指されないレシート)の一覧。撮る画面のカードに出す店名・印字の合計・写真の枚数を添える(データと照合 §4.6)
  const results = await all(c.var.db, drafts())
  const now = new Date()
  return c.json({
    drafts: results.map((r) => ({
      id: r.id,
      uploadedAt: r.uploaded_at,
      read: readDisplay(r.ai_status, r.ai_requested_at, now),
      errorKind: r.ai_error_kind,
      storeName: r.store_name === '' ? null : r.store_name,
      printedTotal: r.printed_total,
      imageCount: r.image_count,
    })),
  })
})

/** レシート 1 枚の詳しい形(`GET /api/receipts/:id` と確かめて保存の画面の口 §4.7)。無ければ null */
export async function receiptDetail(db: D1Database, id: number) {
  const row = await first(db, receiptRow(id))
  return row ? present(row, await all(db, imagesOf(id)), new Date()) : null
}

receipts.get('/:id{[0-9]+}', async (c) => {
  const detail = await receiptDetail(c.var.db, Number(c.req.param('id')))
  return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
})

receipts.get('/:id{[0-9]+}/images/:position{[0-9]+}', async (c) => {
  const img = await first(c.var.db, storedImageKey(Number(c.req.param('id')), Number(c.req.param('position'))))
  if (!img) return c.json({ error: 'not_found' }, 404)
  // URL だけで端末に控えさせず、毎回 R2 の ETag で聞き直させる(同じ写真なら 304 で中身を送らない)。id は使い回さない(移行 0010)が、
  // 写しから戻して番号の続きを失ったときにも前のレシートの写真を出さない(データと照合 §1.7)
  const obj = await c.env.RECEIPTS.get(img.r2_key, { onlyIf: c.req.raw.headers })
  if (!obj) return c.json({ error: 'not_found' }, 404)
  const headers = { 'content-type': 'image/jpeg', 'cache-control': 'private, no-cache', etag: obj.httpEtag }
  if (!('body' in obj)) return new Response(null, { status: 304, headers })
  return new Response(obj.body, { headers })
})

// 読み取り: 読み取り待ちならその回を読む。読めなかった(時間切れを含む)なら回を 1 増やして読み直す(§2.1)
receipts.post('/:id{[0-9]+}/read', async (c) => {
  const db = c.var.db
  const id = Number(c.req.param('id'))
  // 行と画像は 1 つの batch で読む(間に消して作り直した別のレシートの画像を混ぜない)
  const [[row], images] = await run(db, receiptRow(id), imagesOf(id))
  if (!row) return c.json({ error: 'not_found' }, 404)
  const ref = { id, clientRequestId: row.client_request_id }
  if (images.some((i) => i.stored_at === null)) return c.json({ error: 'images_not_stored' }, 409)

  const display = readDisplay(row.ai_status, row.ai_requested_at, new Date())
  if (display === 'read') return c.json({ error: 'already_read' }, 409)

  let attempt = row.ai_attempt
  if (display === 'failed' || display === 'timed_out') {
    const [res] = await run(db, restartRead(ref, attempt, nowIso()))
    if (res.changes === 0) {
      // 読み直しの規則(データと照合の表 VR): 捨てられていた(作り直した別のレシートを含む)なら 404、あれば同時の読み直し 409 conflict
      const [now] = await all(db, receiptRow(id)).then((rows) => rows.filter((r) => r.client_request_id === row.client_request_id))
      return now ? c.json({ error: 'conflict' }, 409) : c.json({ error: 'not_found' }, 404)
    }
    attempt += 1
  }

  const [itemCategories, stockItems] = await run(
    db,
    // へそくりから引く種類は渡さない(へそくりから出すかは人が決める。表 Z)
    activeItemCategoriesExceptKinds(kindsWith('withdraw')),
    // やめた品物は渡さない(データと照合 §1.14)
    activeStockItems(),
  )
  const bytes: Uint8Array[] = []
  for (const img of images) {
    const obj = await c.env.RECEIPTS.get(img.r2_key)
    if (!obj) return c.json({ error: 'image_missing' }, 409)
    bytes.push(new Uint8Array(await obj.arrayBuffer()))
  }

  const outcome = await readReceipt(c.env, bytes, itemCategories, stockItems)
  // 今の回の応答だけを書く(遅れた前の回・2 回目の同時の読み取り・読む間に消して作り直した別のレシートは 0 行)
  if (outcome.ok) {
    await run(db, writeReadResult(ref, attempt, JSON.stringify(outcome.result), outcome.model))
  } else {
    await run(db, writeReadFailure(ref, attempt, outcome.kind, outcome.model))
  }
  const [[after], afterImages] = await run(db, receiptRow(id), imagesOf(id))
  // 読む間に捨てられた(作り直した別のレシートを含む)なら、頼んだレシートはもう無い
  if (!after || after.client_request_id !== row.client_request_id) return c.json({ error: 'not_found' }, 404)
  return c.json(present(after, afterImages, new Date()))
})

// 下書きを捨てる: 保存されていないときだけ行を消し、消せたら R2 の画像を消す(§1.7)。
// 行を先に消すのは、同時に走った保存が勝ったときに、保存した支出の写真を消さないため
receipts.delete('/:id{[0-9]+}', async (c) => {
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const [[row], images] = await run(db, receiptRow(id), imagesOf(id))
  if (!row) return c.json({ error: 'not_found' }, 404)
  if (row.entry_id !== null) return c.json({ error: 'saved_receipt' }, 409)
  const [res] = await run(db, deleteUnsavedReceipt({ id, clientRequestId: row.client_request_id }))
  if (res.changes === 0) return c.json({ error: 'saved_receipt' }, 409)
  if (images.length > 0) await c.env.RECEIPTS.delete(images.map((i) => i.r2_key))
  return c.body(null, 204)
})
