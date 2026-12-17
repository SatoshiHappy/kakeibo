// 毎月決まった支出の登録の口。正本: docs/設計/データと照合.md §1.17・§4.12
import { Hono } from 'hono'
import { firstOn } from '../domain/recurring'
import { createRecurringBody as createBody, updateRecurringBody as updateBody } from '../../shared/contracts/inputs'
import { jstDate, nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { activeItemCategories, itemCategoryState } from '../db/item_categories'
import { methodLabels } from '../db/payment_methods'
import { checkPaidFrom, paidFromCheckReads, paidFromChoices, paidFromReads } from '../services/paidFrom'
import type { PaidFrom } from '../domain/paidFrom'
import { activeRecurring, endRecurring, insertRecurring, recurringIdByRequest, recurringState, updateRecurring } from '../db/recurring_entries'
import { ok, transact, transactOk, type Tx } from '../db/run'
import { jsonBody } from '../http/json'
import { validBurdens } from '../services/burdens'
import { members } from '../db/users'
import type { BurdenCode } from '../../shared/burdens'

/** 結果の優先順(§4.12)の 3 つ目以降: やめた商品カテゴリ → 負担(表 BD) → 支払元(表 PF) → 今日より前の日(直すときは次に作る日を変えたときだけ) */
function refusal(t: Tx, b: PaidFrom & { itemCategoryId: number; burden: BurdenCode; burdenUserId: number | null; nextOn: string }, current: (PaidFrom & { nextOn: string }) | null, today: string) {
  const [cat, ...paidRows] = t.run(itemCategoryState(b.itemCategoryId), ...paidFromCheckReads(b))
  const itemCategory = cat[0]
  if (!itemCategory || itemCategory.retired_at !== null) return t.refuse('invalid_item_category')
  if (!validBurdens(t, [b])) return t.refuse('invalid_burden')
  if (checkPaidFrom(b, paidRows, current) === null) return t.refuse('invalid_payment_method')
  if (b.nextOn !== current?.nextOn && b.nextOn < today) return t.refuse('past_date')
  return null
}

/** 断りの状態の番号(表 VR の VR13・VR14。ほかは §4.12 の 400) */
const STATUS = { not_found: 404, changed: 409, invalid_item_category: 400, invalid_burden: 400, invalid_payment_method: 400, past_date: 400 } as const

export const recurring = new Hono<AppEnv>()

// 止めていない登録の一覧と、選べる商品カテゴリ・決済方法(画面は API 1 回。基盤 §2.3)
recurring.get('/', async (c) => {
  const [items, itemCategories, methods, people, selectable, walletRows] = transactOk(c.var.db, (t) =>
    t.run(activeRecurring(), activeItemCategories(), methodLabels(), members(), ...paidFromReads()),
  )
  const choices = paidFromChoices(selectable, walletRows, c.get('user').id)
  return c.json({
    items: items.map((r) => ({
      id: r.id,
      name: r.name,
      itemCategoryId: r.category_id,
      burden: r.burden,
      burdenUserId: r.burden_user_id,
      amount: r.amount,
      paymentMethod: r.payment_method,
      fromAssetId: r.from_asset_id,
      dayOfMonth: r.day_of_month,
      nextOn: r.next_on,
      updatedAt: r.updated_at,
    })),
    itemCategories,
    paymentMethods: methods,
    ...choices,
    // 負担の自費の人の選択肢(表 BD)
    people: people.map((p) => ({ userId: p.id, name: p.display_name })),
    today: jstDate(),
  })
})

recurring.post('/', async (c) => {
  const parsed = await jsonBody(c, createBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const user = c.get('user').id
  const today = jstDate()
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const existing = t.first(recurringIdByRequest(b.clientRequestId))
    if (existing) return ok({ id: existing.id, reused: true })
    const nextOn = b.nextOn ?? firstOn(today, b.dayOfMonth)
    const refused = refusal(t, { ...b, nextOn }, null, today)
    if (refused) return refused
    const [inserted] = t.run(insertRecurring(b, nextOn, user, now))
    return ok({ id: inserted.lastRowId, reused: false })
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return r.value.reused ? c.json({ id: r.value.id, reused: true }, 200) : c.json({ id: r.value.id }, 201)
})

// 直す: 次に作る支出から効く(作った支出は変えない。§1.17)
recurring.put('/:id{[0-9]+}', async (c) => {
  const parsed = await jsonBody(c, updateBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const id = Number(c.req.param('id'))
  const today = jstDate()
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const row = t.first(recurringState(id))
    if (!row || row.ended_at !== null) return t.refuse('not_found') // 表 VR の VR13
    // 開いた後にほかの人が直した・毎日の判定が作って次に作る日を進めた(VR14)
    if (row.updated_at !== b.baseUpdatedAt) return t.refuse('changed')
    // 今の組(表 PF の 5)。支出の固定費入力は決済方法を必ず持つ(CHECK)
    const refused = refusal(t, b, { paymentMethod: row.payment_method ?? '', fromAssetId: row.from_asset_id, nextOn: row.next_on }, today)
    if (refused) return refused
    t.run(updateRecurring(id, b, now))
    return ok(id)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ id: r.value })
})

// 止める(行は消さない。作った支出が指すため)
recurring.delete('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(endRecurring(id, now))
    return res.changes === 0 ? t.refuse('not_found') : ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, 404)
  return c.body(null, 204)
})
