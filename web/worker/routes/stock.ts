// 消耗品の在庫の口。正本: docs/設計/データと照合.md §1.14・§1.15・§2.5・表 S・表 U
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { undoCutoff } from '../domain/stock'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { createStockBody, stockCountBody, updateStockBody } from '../../shared/contracts/inputs'
import { all, first, run } from '../db/run'
import { insertStockItem, stockRetiredAt, updateStockItem } from '../db/stock_items'
import { changed } from '../http/refused'
import { deleteUse, insertCount, insertFirstCount, insertUse, latestMoves, useMove } from '../db/stock_moves'
import { stockOverview } from '../services/stock'

async function body<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  return schema.safeParse(await c.req.json().catch(() => undefined))
}

/** 書けなかったときの理由(表 U の優先順 U1 → U2)。どちらでもなければ null */
async function itemRefusal(c: Context<AppEnv>, id: number) {
  const s = await first(c.var.db, stockRetiredAt(id))
  if (!s) return c.json({ error: 'not_found' }, 404)
  if (s.retired_at !== null) return c.json({ error: 'retired' }, 409)
  return null
}

export const stock = new Hono<AppEnv>()

stock.get('/', async (c) => {
  const now = new Date()
  const [items, latest] = await Promise.all([
    stockOverview(c.var.db, now),
    // 品物ごとの最新の動き。U9 に当たる(使った・10 分以内)なら取り消せる
    all(c.var.db, latestMoves()),
  ])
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

// 品物を登録する。最初の数は入れ直し(count)として同じ batch で書く(§2.5)
stock.post('/', async (c) => {
  const parsed = await body(c, createStockBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const db = c.var.db
  const user = c.get('user')
  const now = nowIso()
  let createdId: number
  try {
    const [inserted] = await run(db, insertStockItem(b.name, b.notifyDays, user.id, now), insertFirstCount(b.name, b.count, user.id, now))
    createdId = inserted.lastRowId
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    throw e
  }
  return c.json({ id: createdId }, 201)
})

// 名前・知らせる日数を直す・やめる/戻す(§1.14。やめていてもできる。数は変わらない)
stock.patch('/:id{[0-9]+}', async (c) => {
  const parsed = await body(c, updateStockBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const id = Number(c.req.param('id'))
  try {
    const [res] = await run(c.var.db, updateStockItem(id, b, nowIso()))
    if (res.changes === 0) return c.json({ error: 'not_found' }, 404)
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    throw e
  }
  return c.json({ id })
})

// 「使った」(表 U の U1〜U4)。数が 1 以上かを同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/use', async (c) => {
  const id = Number(c.req.param('id'))
  const [res] = await run(c.var.db, insertUse(id, c.get('user').id, nowIso()))
  if (res.changes === 1) return c.json({ moveId: res.lastRowId }, 201)
  return (await itemRefusal(c, id)) ?? c.json({ error: 'no_stock' }, 409)
})

// 今の数を入れ直す(表 U の U1・U2・U5)。delta = c − n(s) を同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/count', async (c) => {
  const parsed = await body(c, stockCountBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const c_ = parsed.data.count
  const [res] = await run(c.var.db, insertCount(id, c_, c.get('user').id, nowIso()))
  if (res.changes === 1) return c.json({ moveId: res.lastRowId }, 201)
  // 断られた後に戻された(やめた品物が戻った)なら、読んだ後の変化(表 VR の読み直しの規則)
  return (await itemRefusal(c, id)) ?? changed(c)
})

// 「使った」の取り消し(表 U の U1・U2・U6〜U9)。条件を WHERE に入れた 1 つの DELETE で消し、消せなければ読み直して理由を返す
stock.delete('/:id{[0-9]+}/moves/:moveId{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const moveId = Number(c.req.param('moveId'))
  const db = c.var.db
  const cutoff = undoCutoff(new Date())
  const [res] = await run(db, deleteUse(id, moveId, cutoff))
  if (res.changes === 1) return c.body(null, 204)
  const refused = await itemRefusal(c, id)
  if (refused) return refused
  const move = await first(db, useMove(id, moveId))
  // U6。品物の not_found(U1)と分ける(ほかの端末が先に取り消したときに「品物が外れた」と誤って出さないため)
  if (!move) return c.json({ error: 'move_not_found' }, 404)
  if (move.has_later === 1) return c.json({ error: 'not_latest' }, 409) // U7
  return c.json({ error: 'undo_expired' }, 409) // U8
})
