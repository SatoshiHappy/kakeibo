// 振込の画面の口(負担額・振込の記録)。正本: docs/設計/データと照合.md §1.19・表 TR・表 TX・表 TD・§4.15
import { Hono, type Context } from 'hono'
import type { z } from 'zod'
import { contributionBody, contributionPaymentBody, contributionPaymentDeleteQuery, emergencyFundBody, month as monthSchema, weddingFundBody } from '../../shared/contracts/inputs'
import { upsertContributionAmount } from '../db/contribution_amounts'
import { contributionPayments, deleteContributionPayment, insertContributionPayment } from '../db/contribution_payments'
import { celebrationOf, insertCelebration } from '../db/contribution_celebrations'
import { contributionsView as view } from '../services/contributions'
import { upsertWeddingFundAmount, weddingFundAmounts } from '../db/wedding_fund_amounts'
import { emergencyFund, upsertEmergencyFund } from '../db/emergency_fund'
import { ok, transact, transactOk } from '../db/run'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'

async function parse<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

export const contributions = new Hono<AppEnv>()

contributions.get('/', async (c) => {
  const [views, fund, emergency] = transactOk(c.var.db, (t) => [view(t), t.all(weddingFundAmounts()), t.first(emergencyFund())] as const)
  return c.json({ weddingFund: fund.map((r) => ({ fromMonth: r.from_month, amount: r.amount })), emergencyFund: emergency?.amount ?? 0, members: views.map((v) => v.m) })
})

// 結婚資金の月の額(§1.22)。fromMonth から効く額を書く(同じ月は置き換える)
contributions.put('/wedding-fund', async (c) => {
  const parsed = await parse(c, weddingFundBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  transactOk(c.var.db, (t) => t.run(upsertWeddingFundAmount(parsed.data.fromMonth, parsed.data.amount)))
  return c.json({ ok: true as const })
})

// 表 TD の TD13・TD14: もしもの時のお金(§1.26。世帯で 1 つの額を置き換える。次に残高を入れたときから内訳に効く)
contributions.put('/emergency-fund', async (c) => {
  const parsed = await parse(c, emergencyFundBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const now = nowIso()
  transactOk(c.var.db, (t) => t.run(upsertEmergencyFund(parsed.data.amount, now)))
  return c.json({ ok: true as const })
})

const userIdOf = (c: Context<AppEnv>) => Number(c.req.param('userId'))

// 表 TD の 9・10
contributions.put('/:userId{[0-9]+}', async (c) => {
  const parsed = await parse(c, contributionBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const userId = userIdOf(c)
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(upsertContributionAmount(userId, parsed.data.fromMonth, parsed.data.contribution))
    return res.changes === 0 ? t.refuse('not_found') : ok(null) // TD9
  })
  if (!r.ok) return c.json({ error: r.error }, 404)
  return c.json({ ok: true as const })
})

// 表 TD の 1〜4
contributions.post('/:userId{[0-9]+}/payments', async (c) => {
  const parsed = await parse(c, contributionPaymentBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const userId = userIdOf(c)
  const by = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const found = view(t).find((v) => v.m.userId === userId)
    if (!found) return t.refuse('not_found') // TD1
    const member = found.m
    if (member.next === null || member.contribution === null) return t.refuse('no_contribution') // TD2
    if (parsed.data.month !== member.next.month) return t.refuse('month_mismatch') // TD3
    // due = その月(次の月)に効く負担額 = 表 TR の負担額(§1.20)
    t.run(insertContributionPayment(userId, parsed.data.month, member.contribution, parsed.data.paid, found.extrasTotal, by, now))
    // 表 CB: その人のその月分の初めての記録なら印を入れてお祝いを出させる(取り消しても印は残る = 入れ直しでは出さない)
    const firstRecord = t.first(celebrationOf(userId, parsed.data.month)) === null
    if (firstRecord) t.run(insertCelebration(userId, parsed.data.month, now))
    return ok(firstRecord)
  })
  if (!r.ok) return c.json({ error: r.error }, r.error === 'not_found' ? 404 : 409)
  return c.json({ ok: true as const, firstRecord: r.value })
})

// 表 TD の 5〜8
contributions.delete('/:userId{[0-9]+}/payments/:month{[0-9]+-[0-9]+}', async (c) => {
  const q = contributionPaymentDeleteQuery.safeParse(c.req.query())
  const m = monthSchema.safeParse(c.req.param('month'))
  if (!q.success || !m.success) return c.json({ error: 'invalid_query' }, 400)
  const userId = userIdOf(c)
  const month = m.data
  const r = transact(c.var.db, (t) => {
    // 人ごとに新しい月の順。先頭がその人の最後の月
    const mine = t.all(contributionPayments()).filter((p) => p.user_id === userId)
    const target = mine.find((p) => p.month === month)
    if (!target) return t.refuse('not_found') // TD5
    if (target.created_at !== q.data.createdAt) return t.refuse('changed') // TD6
    if (mine[0]?.month !== month) return t.refuse('not_latest') // TD7
    t.run(deleteContributionPayment(userId, month))
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, r.error === 'not_found' ? 404 : 409)
  return c.body(null, 204)
})
