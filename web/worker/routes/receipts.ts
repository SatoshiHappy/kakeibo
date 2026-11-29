// レシート(下書き)の口。正本: docs/設計/データと照合.md §1.7・§2.1・表 R
import { clientRequestId as clientRequestIdSchema } from '../../shared/contracts/common'
import { kindsWith } from '../../shared/kinds'
import { Hono } from 'hono'
import { readReceipt } from '../ai/reader'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { activeItemCategoriesExceptKinds } from '../db/item_categories'
import { imagesOf, insertImage, markImageStored, storedImageKey } from '../db/receipt_images'
import { deleteUnsavedReceipt, insertReceipt, receiptIdByRequest, restartRead, writeReadFailure, writeReadResult } from '../db/receipts'
import { drafts, receiptRow } from '../db/reads/receipts'
import { ok, transact, transactOk } from '../db/run'
import { activeStockItems } from '../db/stock_items'
import { readDisplay } from '../domain/receipts'
import { presentReceipt, receiptDetail } from '../services/receipts'
import { readForm } from '../http/form'
import { readReceiptBody } from '../../shared/contracts/inputs'
import { must } from '../../shared/must'

const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 10 * 1024 * 1024 // Claude API の 1 枚の上限(基盤 §4)

export const receipts = new Hono<AppEnv>()

// 画像を送る(R3 = tx → 外を待つ → tx。基盤 §9.2): 先に 1 回の tx で行を入れ(送り直しならその行)、次に R2 に置き、置けた画像ごとに stored_at を入れる(§1.7 の置く順)
receipts.post('/', async (c) => {
  const { clientRequestId, images: sent } = readForm('POST /api/receipts', await c.req.formData())
  const files = sent.filter((f): f is File => f instanceof File)
  if (typeof clientRequestId !== 'string' || !clientRequestIdSchema.safeParse(clientRequestId).success)
    return c.json({ error: 'invalid_request_id' }, 400)
  if (files.length === 0 || files.length > MAX_IMAGES) return c.json({ error: 'invalid_image_count' }, 400)
  if (files.some((f) => f.type !== 'image/jpeg')) return c.json({ error: 'jpeg_only' }, 400)
  if (files.some((f) => f.size === 0 || f.size > MAX_IMAGE_BYTES)) return c.json({ error: 'invalid_image_size' }, 400)

  const db = c.var.db
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(db, (t) => {
    const existing = t.first(receiptIdByRequest(clientRequestId))
    const receiptId = existing
      ? existing.id
      : t.run(
          insertReceipt(clientRequestId, user, now),
          ...files.map((f, i) => insertImage(clientRequestId, i + 1, `receipts/${crypto.randomUUID()}.jpg`, f.size, now)),
        )[0].lastRowId
    const images = t.all(imagesOf(receiptId))
    // 送り直しで写真の数が前の送信と違う
    if (images.length !== files.length) return t.refuse('image_count_mismatch')
    return ok({ receiptId, reused: existing !== null, images })
  })
  if (!r.ok) return c.json({ error: r.error }, 409)
  const { receiptId, reused, images } = r.value

  // 送り直しのときは、まだ置けていない画像だけを置く(置くのを待つ間はほかの要求が割り込むので、置いた後の tx は画像の行を自然なキーで指す)
  for (const img of images) {
    if (img.stored_at !== null) continue
    // 写真の番号は作る文(上の INSERT の i + 1)が 1 から振り、数も上で合わせたので、対応する写真がある
    const file = must(files[img.position - 1], '写真の数は上の tx で合わせた')
    await c.env.RECEIPTS.put(img.r2_key, await file.arrayBuffer(), { httpMetadata: { contentType: 'image/jpeg' } })
    const at = nowIso()
    transactOk(db, (t) => t.run(markImageStored(img.r2_key, at)))
  }
  return c.json({ id: receiptId }, reused ? 200 : 201)
})

receipts.get('/', async (c) => {
  // 下書き(どの支出からも指されないレシート)の一覧。撮る画面のカードに出す店名・印字の合計・写真の枚数を添える(データと照合 §4.6)
  const results = transactOk(c.var.db, (t) => t.all(drafts()))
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

receipts.get('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const now = new Date()
  const detail = transactOk(c.var.db, (t) => receiptDetail(t, id, now))
  return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
})

receipts.get('/:id{[0-9]+}/images/:position{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const position = Number(c.req.param('position'))
  // 鍵を tx 1 回で読み、画像は tx の外で R2 から読む(外を待つのは tx の後)
  const img = transactOk(c.var.db, (t) => t.first(storedImageKey(id, position)))
  if (!img) return c.json({ error: 'not_found' }, 404)
  // URL だけで端末に控えさせず、毎回 R2 の ETag で聞き直させる(同じ写真なら 304 で中身を送らない)。id は使い回さない(移行 0010)が、
  // 写しから戻して番号の続きを失ったときにも前のレシートの写真を出さない(データと照合 §1.7)
  const obj = await c.env.RECEIPTS.get(img.r2_key, { onlyIf: c.req.raw.headers })
  if (!obj) return c.json({ error: 'not_found' }, 404)
  const headers = { 'content-type': 'image/jpeg', 'cache-control': 'private, no-cache', etag: obj.httpEtag }
  if (!('body' in obj)) return new Response(null, { status: 304, headers })
  return new Response(obj.body, { headers })
})

// 読み取り(R3): 1 回目の tx で表 RR(データと照合 §2.1)のとおりに断るか回を決め(読み取り待ちならその回を読む。読めなかった・時間切れと、
// 人が頼んだ読めたものの読み直しは回を 1 増やす)、R2・外の AI を待ち、2 回目の tx で今の回の応答だけを書く(読む間の作り直し・遅れた前の回は書く文の照らしで 0 行)
receipts.post('/:id{[0-9]+}/read', async (c) => {
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const parsed = readReceiptBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { reread } = parsed.data
  const startedAt = nowIso()
  const r = transact(db, (t) => {
    const [[row], images] = t.run(receiptRow(id), imagesOf(id))
    if (!row) return t.refuse('not_found')
    const ref = { id, clientRequestId: row.client_request_id }
    if (row.entry_id !== null) return t.refuse('saved_receipt')
    if (images.some((i) => i.stored_at === null)) return t.refuse('images_not_stored')
    const display = readDisplay(row.ai_status, row.ai_requested_at, new Date())
    if (display === 'read' && !reread) return t.refuse('already_read')
    let attempt = row.ai_attempt
    if (display !== 'reading') {
      t.run(restartRead(ref, attempt, startedAt))
      attempt += 1
    }
    const [itemCategories, stockItems] = t.run(
      // へそくりから引く種類は渡さない(へそくりから出すかは人が決める。表 Z)
      activeItemCategoriesExceptKinds(kindsWith('withdraw')),
      // やめた品物は渡さない(データと照合 §1.14)
      activeStockItems(),
    )
    return ok({ ref, attempt, images, itemCategories, stockItems })
  })
  if (!r.ok) return c.json({ error: r.error }, r.error === 'not_found' ? 404 : 409)
  const { ref, attempt, images, itemCategories, stockItems } = r.value

  const bytes: Uint8Array[] = []
  for (const img of images) {
    const obj = await c.env.RECEIPTS.get(img.r2_key)
    if (!obj) return c.json({ error: 'image_missing' }, 409)
    bytes.push(new Uint8Array(await obj.arrayBuffer()))
  }
  const outcome = await readReceipt(c.env, bytes, itemCategories, stockItems)

  const after = transactOk(db, (t) => {
    // 今の回の応答だけを書く(遅れた前の回・2 回目の同時の読み取り・読む間に消して作り直した別のレシートは 0 行)
    t.run(outcome.ok ? writeReadResult(ref, attempt, JSON.stringify(outcome.result), outcome.model) : writeReadFailure(ref, attempt, outcome.kind, outcome.model))
    const [[row], afterImages] = t.run(receiptRow(id), imagesOf(id))
    return row && row.client_request_id === ref.clientRequestId ? { row, images: afterImages } : null
  })
  // 読む間に捨てられた(作り直した別のレシートを含む)なら、頼んだレシートはもう無い
  if (!after) return c.json({ error: 'not_found' }, 404)
  return c.json(presentReceipt(after.row, after.images, new Date()))
})
// 下書きを捨てる: 保存されていないときだけ行を消し(1 回の tx)、消せたら R2 の画像を消す(§1.7)。
// 行を先に消すのは、画像を消すのを待つ間に走った保存が、消した画像を指さないため
receipts.delete('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const r = transact(c.var.db, (t) => {
    const [[row], images] = t.run(receiptRow(id), imagesOf(id))
    if (!row) return t.refuse('not_found')
    if (row.entry_id !== null) return t.refuse('saved_receipt')
    t.run(deleteUnsavedReceipt({ id, clientRequestId: row.client_request_id }))
    return ok(images.map((i) => i.r2_key))
  })
  if (!r.ok) return c.json({ error: r.error }, r.error === 'not_found' ? 404 : 409)
  if (r.value.length > 0) await c.env.RECEIPTS.delete(r.value)
  return c.body(null, 204)
})
