// 消耗品の在庫の口。正本: docs/設計/データと照合.md §1.14・§1.15・§2.5・表 S・表 U
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { stockStatus, undoCutoff, type StockStatus } from '../domain/stock'
import { jstDate, nowIso } from '../time'
import type { AppEnv } from '../types'
import { createStockBody, stockCountBody, updateStockBody } from '../../shared/contracts/inputs'
import { stockWithQuantityStmt } from '../db/reads/stock'
import { insertStockItemStmt, stockItemIdByName, stockRetiredAt, updateStockItem } from '../db/stock_items'
import { deleteUse, insertCount, insertFirstCountStmt, insertUse, listLatestMoves, recentUsesStmt, useMove } from '../db/stock_moves'

export type StockOverviewItem = {
  id: number
  name: string
  notifyDays: number
  retired: boolean
  alerted: boolean
  quantity: number
  /** やめた品物は null(表 S に掛けない) */
  status: StockStatus | null
}

/** すべての品物と、やめていない品物の表 S。一覧の口と通知の判定(表 N)が使う */
export async function stockOverview(db: D1Database, now: Date): Promise<StockOverviewItem[]> {
  // 窓 = 品物ごとに新しい「使った」最大 4 つ(§2.5)
  const [items, uses] = await db.batch<Record<string, unknown>>([stockWithQuantityStmt(db), recentUsesStmt(db)])
  const dates = new Map<number, string[]>()
  for (const u of uses!.results) {
    const id = u.stock_item_id as number
    dates.set(id, [...(dates.get(id) ?? []), jstDate(new Date(u.moved_at as string))])
  }
  const today = jstDate(now)
  return items!.results.map((r) => {
    const retired = r.retired_at !== null
    const quantity = r.quantity as number
    return {
      id: r.id as number,
      name: r.name as string,
      notifyDays: r.notify_days as number,
      retired,
      alerted: r.alerted_at !== null,
      quantity,
      status: retired
        ? null
        : stockStatus({ quantity, useDatesNewestFirst: dates.get(r.id as number) ?? [], notifyDays: r.notify_days as number, today }),
    }
  })
}

async function body<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  return schema.safeParse(await c.req.json().catch(() => undefined))
}

/** 書けなかったときの理由(表 U の優先順 U1 → U2)。どちらでもなければ null */
async function itemRefusal(c: Context<AppEnv>, id: number) {
  const s = await stockRetiredAt(c.env.DB, id)
  if (!s) return c.json({ error: 'not_found' }, 404)
  if (s.retired_at !== null) return c.json({ error: 'retired' }, 409)
  return null
}

export const stock = new Hono<AppEnv>()

stock.get('/', async (c) => {
  const now = new Date()
  const [items, latest] = await Promise.all([
    stockOverview(c.env.DB, now),
    // 品物ごとの最新の動き。U9 に当たる(使った・10 分以内)なら取り消せる
    listLatestMoves(c.env.DB),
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
  const db = c.env.DB
  const user = c.get('user')
  const now = nowIso()
  try {
    await db.batch([insertStockItemStmt(db, b.name, b.notifyDays, user.id, now), insertFirstCountStmt(db, b.name, b.count, user.id, now)])
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    throw e
  }
  const created = (await stockItemIdByName(db, b.name))!
  return c.json({ id: created.id }, 201)
})

// 名前・知らせる日数を直す・やめる/戻す(§1.14。やめていてもできる。数は変わらない)
stock.patch('/:id{[0-9]+}', async (c) => {
  const parsed = await body(c, updateStockBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const id = Number(c.req.param('id'))
  try {
    if ((await updateStockItem(c.env.DB, id, b, nowIso())) === 0) return c.json({ error: 'not_found' }, 404)
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    throw e
  }
  return c.json({ id })
})

// 「使った」(表 U の U1〜U4)。数が 1 以上かを同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/use', async (c) => {
  const id = Number(c.req.param('id'))
  const res = await insertUse(c.env.DB, id, c.get('user').id, nowIso())
  if (res.changes === 1) return c.json({ moveId: res.last_row_id }, 201)
  return (await itemRefusal(c, id)) ?? c.json({ error: 'no_stock' }, 409)
})

// 今の数を入れ直す(表 U の U1・U2・U5)。delta = c − n(s) を同じ文で数える(§2.5)
stock.post('/:id{[0-9]+}/count', async (c) => {
  const parsed = await body(c, stockCountBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const c_ = parsed.data.count
  const res = await insertCount(c.env.DB, id, c_, c.get('user').id, nowIso())
  if (res.changes === 1) return c.json({ moveId: res.last_row_id }, 201)
  return (await itemRefusal(c, id))!
})

// 「使った」の取り消し(表 U の U1・U2・U6〜U9)。条件を WHERE に入れた 1 つの DELETE で消し、消せなければ読み直して理由を返す
stock.delete('/:id{[0-9]+}/moves/:moveId{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const moveId = Number(c.req.param('moveId'))
  const db = c.env.DB
  const cutoff = undoCutoff(new Date())
  if ((await deleteUse(db, id, moveId, cutoff)) === 1) return c.body(null, 204)
  const refused = await itemRefusal(c, id)
  if (refused) return refused
  const move = await useMove(db, id, moveId)
  // U6。品物の not_found(U1)と分ける(ほかの端末が先に取り消したときに「品物が外れた」と誤って出さないため)
  if (!move) return c.json({ error: 'move_not_found' }, 404)
  if (move.has_later === 1) return c.json({ error: 'not_latest' }, 409) // U7
  return c.json({ error: 'undo_expired' }, 409) // U8
})
