// 毎月決まった支出の登録の口。正本: docs/設計/データと照合.md §1.17・§4.12
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { firstOn } from '../recurring'
import { createRecurringBody as createBody, updateRecurringBody as updateBody } from '../../shared/contracts/inputs'
import { jstDate, nowIso } from '../time'
import type { AppEnv } from '../types'
import { activeCategories, categoryState } from '../db/categories'
import { methodExists, methodLabels } from '../db/payment_methods'
import { activeRecurring, endRecurring, insertRecurring, recurringIdByRequest, recurringState, updateRecurring } from '../db/recurring_expenses'
import { first, run } from '../db/run'

async function body<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

/** 結果の優先順(§4.12)の 3 つ目以降: やめた費目 → 知らない支払い方法 → 今日より前の日(直すときは次に作る日を変えたときだけ) */
async function refusal(db: D1Database, b: { categoryId: number; paymentMethod: string; nextOn: string }, currentNextOn: string | null) {
  const [cat, pm] = await run(db, categoryState(b.categoryId), methodExists(b.paymentMethod))
  const category = cat[0]
  if (!category || category.retired_at !== null) return 'invalid_category'
  if (pm.length === 0) return 'invalid_payment_method'
  if (b.nextOn !== currentNextOn && b.nextOn < jstDate()) return 'past_date'
  return null
}

/** 読んでから書くまでの間に費目がやめられた(トリガー recurring_category_active_on_*) */
const retiredMeanwhile = (e: unknown) => e instanceof Error && e.message.includes('recurring expense category retired')

export const recurring = new Hono<AppEnv>()

// 止めていない登録の一覧と、選べる費目・支払い方法(画面は API 1 回。基盤 §2.3)
recurring.get('/', async (c) => {
  const db = c.env.DB
  const [items, categories, methods] = await run(db, activeRecurring(), activeCategories(), methodLabels())
  return c.json({
    items: items.map((r) => ({
      id: r.id,
      name: r.name,
      categoryId: r.category_id,
      amount: r.amount,
      paymentMethod: r.payment_method,
      dayOfMonth: r.day_of_month,
      nextOn: r.next_on,
    })),
    categories,
    paymentMethods: methods,
    today: jstDate(),
  })
})

recurring.post('/', async (c) => {
  const parsed = await body(c, createBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const db = c.env.DB
  const existing = await first(db, recurringIdByRequest(b.clientRequestId))
  if (existing) return c.json({ id: existing.id, reused: true }, 200)
  const nextOn = b.nextOn ?? firstOn(jstDate(), b.dayOfMonth)
  const refused = await refusal(db, { ...b, nextOn }, null)
  if (refused) return c.json({ error: refused }, 400)
  const now = nowIso()
  try {
    await run(db, insertRecurring(b, nextOn, c.get('user').id, now))
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed: recurring_expenses.client_request_id')) {
      const again = (await first(db, recurringIdByRequest(b.clientRequestId)))!
      return c.json({ id: again.id, reused: true }, 200)
    }
    if (retiredMeanwhile(e)) return c.json({ error: 'invalid_category' }, 400)
    throw e
  }
  const created = (await first(db, recurringIdByRequest(b.clientRequestId)))!
  return c.json({ id: created.id }, 201)
})

// 直す: 次に作る支出から効く(作った支出は変えない。§1.17)
recurring.put('/:id{[0-9]+}', async (c) => {
  const parsed = await body(c, updateBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const row = await first(db, recurringState(id))
  if (!row || row.ended_at !== null) return c.json({ error: 'not_found' }, 404)
  const unchanged = b.baseNextOn !== undefined && b.nextOn === b.baseNextOn
  const nextOn = unchanged ? row.next_on : b.nextOn
  const refused = await refusal(db, { ...b, nextOn }, row.next_on)
  if (refused) return c.json({ error: refused }, 400)
  let changes: number
  try {
    // 日を直していなければ next_on は書かない(読んだ後に Cron が進めても古い値で戻さない)
    const [res] = await run(db, updateRecurring(id, b, unchanged ? null : nextOn, nowIso()))
    changes = res.changes
  } catch (e) {
    if (retiredMeanwhile(e)) return c.json({ error: 'invalid_category' }, 400)
    throw e
  }
  if (changes === 0) return c.json({ error: 'not_found' }, 404)
  return c.json({ id })
})

// 止める(行は消さない。作った支出が指すため)
recurring.delete('/:id{[0-9]+}', async (c) => {
  const [res] = await run(c.env.DB, endRecurring(Number(c.req.param('id')), nowIso()))
  if (res.changes === 0) return c.json({ error: 'not_found' }, 404)
  return c.body(null, 204)
})
