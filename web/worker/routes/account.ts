// 口座の内訳の口(家計の口座の残高の更新)。正本: docs/設計/データと照合.md §1.23・表 AB・表 AD
import { Hono } from 'hono'
import { accountBalanceBody } from '../../shared/contracts/inputs'
import { insertHouseholdBalance } from '../db/asset_balances'
import { run } from '../db/run'
import { jstDate, nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'

export const account = new Hono<AppEnv>()

// 表 AD: 家計の口座の残高を記録する(消さずに足す。最も新しい日の行を使う)
account.post('/balance', async (c) => {
  const parsed = accountBalanceBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  if (parsed.data.recordedOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const [res] = await run(c.var.db, insertHouseholdBalance(parsed.data.recordedOn, parsed.data.amount, c.get('user').id, nowIso()))
  // 家計の口座は移行 0014 が作るので、無いことは起きない(起きたら設定の誤り)
  if (res.changes !== 1) throw new Error('household account is missing')
  return c.json({ ok: true as const })
})
