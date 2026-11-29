// 消耗品の在庫の口。正本: docs/設計/データと照合.md §1.14・§1.15・§2.5・表 S・表 U
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { undoCutoff } from '../domain/stock'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { createStockBody, stockCountBody, updateStockBody } from '../../shared/contracts/inputs'
import { ok, transact, transactOk, type Tx } from '../db/run'
import { insertStockItem, isDuplicateStockName, stockRetiredAt, updateStockItem } from '../db/stock_items'
import { deleteUse, insertCount, insertFirstCount, insertUse, latestMoves, useMove } from '../db/stock_moves'
import { stockOverview } from '../services/stock'

async function body<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  return schema.safeParse(await c.req.json().catch(() => undefined))
}

/** 書けなかったときの理由(表 U の優先順 U1 → U2)。どちらでもなければ null */
function itemRefusal(t: Tx, id: number) {
  const s = t.first(stockRetiredAt(id))
  if (!s) return t.refuse('not_found')
  if (s.retired_at !== null) return t.refuse('retired')
  return null
}

/** 断りの状態の番号(表 U。名前の重なりは §1.14) */
const STATUS = { not_found: 404, move_not_found: 404, retired: 409, no_stock: 409, not_latest: 409, undo_expired: 409, duplicate_name: 409 } as const

export const stock = new Hono<AppEnv>()

stock.get('/', async (c) => {
  const now = new Date()
  // 品物ごとの最新の動き。U9 に当たる(使った・10 分以内)なら取り消せる
  const [items, latest] = transactOk(c.var.db, (t) => [stockOverview(t, now), t.all(latestMoves())] as const)
  const cutoff = undoCutoff(now)
  const undoable = new Map(latest.filter((m) => m.kind === 'use' && m.moved_at >= cutoff).map((m) => [m.stock_item_id, m.id]))
  return c.json({
    items: items.map(({ alerted: _alerted, status, ...rest }) => ({
      ...rest,
      state: status?.state ?? null,
      forecast: status?.forecast ?? null,
      undoableMoveId: rest.retired ? null : (undoable.get(rest.id) ?? null),
    })),
  })
})

// 品物を登録する。最初の数は入れ直し(count)として同じ tx で書く(§2.5)
stock.post('/', async (c) => {
  const parsed = await body(c, createStockBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    try {
      const [inserted] = t.run(insertStockItem(b.name, b.notifyDays, user, now), insertFirstCount(b.name, b.count, user, now))
      return ok(inserted.lastRowId)
    } catch (e) {
      // 名前の重なりの正本は UNIQUE(受けたらすぐ断りを返す = 基盤 §9.2 の R2 の読みに替えるまでの形)
      if (isDuplicateStockName(e)) return t.refuse('duplicate_name')
      throw e
    }
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ id: r.value }, 201)
})

// 名前・知らせる日数を直す・やめる/戻す(§1.14。やめていてもできる。数は変わらない)
stock.patch('/:id{[0-9]+}', async (c) => {
  const parsed = await body(c, updateStockBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const id = Number(c.req.param('id'))
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    try {
      const [res] = t.run(updateStockItem(id, b, now))
      return res.changes === 0 ? t.refuse('not_found') : ok(id)
    } catch (e) {
      if (isDuplicateStockName(e)) return t.refuse('duplicate_name')
      throw e
    }
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ id: r.value })
})

// 「使った」(表 U の U1〜U4)。数が 1 以上かを同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/use', async (c) => {
  const id = Number(c.req.param('id'))
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(insertUse(id, user, now))
    if (res.changes === 1) return ok(res.lastRowId)
    return itemRefusal(t, id) ?? t.refuse('no_stock')
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ moveId: r.value }, 201)
})

// 今の数を入れ直す(表 U の U1・U2・U5)。delta = c − n(s) を同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/count', async (c) => {
  const parsed = await body(c, stockCountBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const count = parsed.data.count
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(insertCount(id, count, user, now))
    if (res.changes === 1) return ok(res.lastRowId)
    // 書く文が 0 行なのは、無い(U1)かやめた(U2)ときだけ(同じ tx の中で戻されること = U10 は起きない)
    const refused = itemRefusal(t, id)
    if (refused) return refused
    throw new Error('stock count: 書けなかったのに品物はあってやめていない(起きない。表 U の U10)')
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ moveId: r.value }, 201)
})

// 「使った」の取り消し(表 U の U1・U2・U6〜U9)。条件を WHERE に入れた 1 つの DELETE で消し、消せなければ同じ tx で読んで理由を返す
stock.delete('/:id{[0-9]+}/moves/:moveId{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const moveId = Number(c.req.param('moveId'))
  const cutoff = undoCutoff(new Date())
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(deleteUse(id, moveId, cutoff))
    if (res.changes === 1) return ok(null)
    const refused = itemRefusal(t, id)
    if (refused) return refused
    const move = t.first(useMove(id, moveId))
    // U6。品物の not_found(U1)と分ける(ほかの端末が先に取り消したときに「品物が外れた」と誤って出さないため)
    if (!move) return t.refuse('move_not_found')
    if (move.has_later === 1) return t.refuse('not_latest') // U7
    return t.refuse('undo_expired') // U8
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.body(null, 204)
})
