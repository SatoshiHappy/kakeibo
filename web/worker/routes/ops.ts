// 運用だけの API(基盤 §9.5 の規則 W の api。運用のアプリにだけあり、Worker から DO へ渡す要求の道は通らない)。
// 画面の契約(shared/contracts)に入れない(画面は呼ばない。入れると契約の版が変わり、開いた画面が読み込み直す)
import { Hono } from 'hono'
import { z } from 'zod'
import { nowIso } from '../../shared/dates'
import { ok, transact } from '../db/run'
import { insertUser, isDuplicateUserEmail } from '../db/users'
import type { AppEnv } from '../types'

export const ops = new Hono<AppEnv>()

const userBody = z.strictObject({ email: z.email().transform((e) => e.toLowerCase()), displayName: z.string().trim().min(1).max(30) })

// 利用者を足す(人を足すときの 3 か所の 1 つ = §3)。同じメールが居れば 409
ops.post('/users', async (c) => {
  const parsed = userBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const now = nowIso()
  const r = transact(c.get('db'), (t) => {
    try {
      return ok(t.run(insertUser(parsed.data.email, parsed.data.displayName, now))[0].lastRowId)
    } catch (e) {
      // 同じメールが居る(users.email の UNIQUE が正本。受けてすぐ断る = 基盤 §9.2 の R2)
      if (isDuplicateUserEmail(e)) return t.refuse('email_taken')
      throw e
    }
  })
  if (!r.ok) return c.json({ error: r.error }, 409)
  return c.json({ id: r.value }, 201)
})
