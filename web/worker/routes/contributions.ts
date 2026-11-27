// 振込の画面の口(負担額・振込の記録)。正本: docs/設計/データと照合.md §1.19・表 TR・表 TX・表 TD・§4.15
import { Hono, type Context } from 'hono'
import type { z } from 'zod'
import { contributionBody, contributionPaymentBody, contributionPaymentDeleteQuery, emergencyFundBody, month as monthSchema, weddingFundBody } from '../../shared/contracts/inputs'
import { upsertContributionAmount } from '../db/contribution_amounts'
import { contributionPayments, deleteLatestContributionPayment, insertContributionPayment } from '../db/contribution_payments'
import { contributionsView as view } from '../services/contributions'
import { upsertWeddingFundAmount, weddingFundAmounts } from '../db/wedding_fund_amounts'
import { emergencyFund, upsertEmergencyFund } from '../db/emergency_fund'
import { run } from '../db/run'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'

async function parse<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

export const contributions = new Hono<AppEnv>()

contributions.get('/', async (c) => {
  const [views, [fund, [emergency]]] = await Promise.all([view(c.var.db), run(c.var.db, weddingFundAmounts(), emergencyFund())])
  return c.json({ weddingFund: fund.map((r) => ({ fromMonth: r.from_month, amount: r.amount })), emergencyFund: emergency?.amount ?? 0, members: views.map((v) => v.m) })
})

// 結婚資金の月の額(§1.22)。fromMonth から効く額を書く(同じ月は置き換える)
contributions.put('/wedding-fund', async (c) => {
  const parsed = await parse(c, weddingFundBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  await run(c.var.db, upsertWeddingFundAmount(parsed.data.fromMonth, parsed.data.amount))
  return c.json({ ok: true as const })
})

// 表 TD の TD13・TD14: もしもの時のお金(§1.26。世帯で 1 つの額を置き換える。次に残高を入れたときから内訳に効く)
contributions.put('/emergency-fund', async (c) => {
  const parsed = await parse(c, emergencyFundBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  await run(c.var.db, upsertEmergencyFund(parsed.data.amount, nowIso()))
  return c.json({ ok: true as const })
})

const userIdOf = (c: Context<AppEnv>) => Number(c.req.param('userId'))

// 表 TD の 9・10
contributions.put('/:userId{[0-9]+}', async (c) => {
  const parsed = await parse(c, contributionBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const [res] = await run(c.var.db, upsertContributionAmount(userIdOf(c), parsed.data.fromMonth, parsed.data.contribution))
  if (res.changes === 0) return c.json({ error: 'not_found' }, 404)
  return c.json({ ok: true as const })
})

// 表 TD の 1〜4
contributions.post('/:userId{[0-9]+}/payments', async (c) => {
  const parsed = await parse(c, contributionPaymentBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const userId = userIdOf(c)
  const found = (await view(db)).find((v) => v.m.userId === userId)
  if (!found) return c.json({ error: 'not_found' }, 404)
  const member = found.m
  if (member.next === null || member.contribution === null) return c.json({ error: 'no_contribution' }, 409)
  if (parsed.data.month !== member.next.month) return c.json({ error: 'month_mismatch' }, 409)
  const lastMonth = member.payments[0]?.month ?? ''
  let changes: number
  try {
    // due = その月(次の月)に効く負担額 = 表 TR の負担額(§1.20)
    const [res] = await run(db, insertContributionPayment(userId, parsed.data.month, member.contribution, parsed.data.paid, found.extrasTotal, lastMonth, c.get('user').id, nowIso()))
    changes = res.changes
  } catch (e) {
    // 同じ月が先に入った
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed: contribution_payments')) return c.json({ error: 'month_mismatch' }, 409)
    throw e
  }
  // 読んだ後にほかの端末が記録・取り消しをした
  if (changes === 0) return c.json({ error: 'month_mismatch' }, 409)
  return c.json({ ok: true as const })
})

// 表 TD の 5〜7
contributions.delete('/:userId{[0-9]+}/payments/:month{[0-9]+-[0-9]+}', async (c) => {
  const q = contributionPaymentDeleteQuery.safeParse(c.req.query())
  const m = monthSchema.safeParse(c.req.param('month'))
  if (!q.success || !m.success) return c.json({ error: 'invalid_query' }, 400)
  const db = c.var.db
  const userId = userIdOf(c)
  const month = m.data
  const [res] = await run(db, deleteLatestContributionPayment(userId, month, q.data.createdAt))
  if (res.changes === 1) return c.body(null, 204)
  const [payments] = await run(db, contributionPayments())
  const mine = payments.filter((p) => p.user_id === userId)
  const target = mine.find((p) => p.month === month)
  if (!target) return c.json({ error: 'not_found' }, 404)
  if (target.created_at !== q.data.createdAt) return c.json({ error: 'changed' }, 409)
  return c.json({ error: 'not_latest' }, 409)
})
