// 振込の画面の口(負担額・振込の記録)。正本: docs/設計/データと照合.md §1.19・表 TR・表 TD・§4.15
import { Hono, type Context } from 'hono'
import type { z } from 'zod'
import { contributionBody, contributionPaymentBody, contributionPaymentDeleteQuery, month as monthSchema } from '../../shared/contracts/inputs'
import { contributionAmounts, upsertContributionAmount } from '../db/contribution_amounts'
import { contributionPayments, deleteLatestContributionPayment, insertContributionPayment } from '../db/contribution_payments'
import { advances } from '../db/reads/contributions'
import { run } from '../db/run'
import { members } from '../db/users'
import { contributionAt } from '../../shared/contributions'
import { nextContribution, nextMonth } from '../domain/contributions'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'

async function parse<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

/** 全部の人の表 TR の行 */
async function view(db: D1Database) {
  const [people, payments, advanceRows, amountRows] = await run(db, members(), contributionPayments(), advances(), contributionAmounts())
  return people.map((p) => {
    const amounts = amountRows.filter((r) => r.user_id === p.id).map((r) => ({ fromMonth: r.from_month, amount: r.amount }))
    const mine = payments.filter((r) => r.user_id === p.id).map((r) => ({ month: r.month, due: r.due, paid: r.paid, advancesTotal: r.advances_total, createdAt: r.created_at }))
    const myAdvances = advanceRows
      .filter((a) => a.owner_id === p.id)
      .map((a) => ({ expenseId: a.id, occurredOn: a.occurred_on, storeName: a.store_name, amount: a.amount, updatedAt: a.updated_at }))
    // 表 TR の負担額 = 次の月に効く負担額(§1.20)。次の月が無ければ TR1
    const month = nextMonth(mine, amounts)
    const contribution = month === null ? null : contributionAt(amounts, month)
    return {
      userId: p.id,
      name: p.display_name,
      contribution,
      amounts,
      next: month === null || contribution === null ? null : nextContribution(month, contribution, mine, myAdvances),
      payments: mine.map((r) => ({ month: r.month, due: r.due, paid: r.paid, createdAt: r.createdAt })),
    }
  })
}

export const contributions = new Hono<AppEnv>()

contributions.get('/', async (c) => c.json({ members: await view(c.var.db) }))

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
  const member = (await view(db)).find((m) => m.userId === userId)
  if (!member) return c.json({ error: 'not_found' }, 404)
  if (member.next === null || member.contribution === null) return c.json({ error: 'no_contribution' }, 409)
  if (parsed.data.month !== member.next.month) return c.json({ error: 'month_mismatch' }, 409)
  const lastMonth = member.payments[0]?.month ?? ''
  let changes: number
  try {
    // due = その月(次の月)に効く負担額 = 表 TR の負担額(§1.20)
    const [res] = await run(db, insertContributionPayment(userId, parsed.data.month, member.contribution, parsed.data.paid, lastMonth, c.get('user').id, nowIso()))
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
