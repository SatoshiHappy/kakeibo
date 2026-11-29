// 口座の内訳の口(家計の口座の残高の更新)。正本: docs/設計/データと照合.md §1.23・§1.24・表 AB・表 AD
import { Hono } from 'hono'
import { accountBalanceBody } from '../../shared/contracts/inputs'
import { transactOk } from '../db/run'
import { jstDate, nowIso } from '../../shared/dates'
import { receivableOf } from '../domain/contributions'
import { recordBalance } from '../services/account'
import { contributionsView } from '../services/contributions'
import type { AppEnv } from '../types'

export const account = new Hono<AppEnv>()

// 表 AD の AD1: 今日の家計の口座の残高を記録し、その時の内訳を固める(消さずに足す。最も新しい行を使う)
account.post('/balance', async (c) => {
  const parsed = accountBalanceBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const today = jstDate()
  const user = c.get('user').id
  const now = nowIso()
  transactOk(c.var.db, (t) => {
    const people = contributionsView(t)
    // まだ振り込まれていない上乗せ(支出の id ごとの全員の分の和)
    const pendingExtras = new Map<number, number>()
    for (const x of people.flatMap((p) => p.pendingExtras)) pendingExtras.set(x.expenseId, (pendingExtras.get(x.expenseId) ?? 0) + x.share)
    const transfers = { receivable: people.reduce((s, p) => s + receivableOf(p.m.next, p.m.amounts, today.slice(0, 7)), 0), pendingExtras }
    const written = t.run(...recordBalance(t, today, parsed.data.amount, transfers, user, now))
    // 家計の口座は移行 0014 が作るので、無いことは起きない(起きたら設定の誤り。投げて tx ごと戻す)
    if (written.length !== 2 || written.some((w) => w.changes !== 1)) throw new Error('household account is missing')
  })
  return c.json({ ok: true as const })
})
