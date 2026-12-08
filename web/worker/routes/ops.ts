// 運用だけの API(基盤 §9.5 の規則 W の api。運用のアプリにだけあり、Worker から DO へ渡す要求の道は通らない)。
// 画面の契約(shared/contracts)に入れない(画面は呼ばない。入れると契約の版が変わり、開いた画面が読み込み直す)
import { Hono } from 'hono'
import { z } from 'zod'
import { isRealDate, nowIso } from '../../shared/dates'
import { kindsWith } from '../../shared/kinds'
import { deleteAllCelebrations } from '../db/contribution_celebrations'
import { insertSettlement } from '../db/extra_settlements'
import { extraForSettlement } from '../db/reads/ops'
import { ok, transact, transactOk } from '../db/run'
import { insertUser, isDuplicateUserEmail } from '../db/users'
import type { AppEnv } from '../types'

export const ops = new Hono<AppEnv>()

const userBody = z.strictObject({ email: z.email().transform((e) => e.toLowerCase()), displayName: z.string().trim().min(1).max(30) })

// 利用者を足す(人を足すときの 3 か所の 1 つ = §3)。同じメールが居れば 409
ops.post('/users', async (c) => {
  const parsed = userBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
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

/** 断りのコード → 状態の番号(表 ES) */
const SETTLEMENT_STATUS = { not_extra: 404, already_settled: 409 } as const

const settlementBody = z.strictObject({ entryId: z.number().int().positive(), settledOn: z.string().refine(isRealDate) })

// 特別費を精算済みにする(データと照合 §1.25・表 ES。振込の外で精算したと家族に頼まれた 1 件ずつ)。
// 入れてよいか(その特別費の上乗せを含む振込の記録が無いこと)は、入れる前に書き出しで確かめる(本番の手順)
ops.post('/extra-settlements', async (c) => {
  const parsed = settlementBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400) // ES1
  const { entryId, settledOn } = parsed.data
  const r = transact(c.var.db, (t) => {
    const [extra] = t.run(extraForSettlement(entryId, kindsWith('topUp')))[0]
    if (!extra) return t.refuse('not_extra') // ES2
    if (extra.settled === 1) return t.refuse('already_settled') // ES3
    t.run(insertSettlement(entryId, settledOn, nowIso())) // ES4
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, SETTLEMENT_STATUS[r.error])
  return c.json({ entryId, settledOn }, 201)
})

// 振込のお祝いの印を全部消す(データと照合 §1.27。2026-12-08 利用者「振り込んだボタンのカウントリセットして」)。消した数を返す
ops.delete('/contribution-celebrations', (c) => {
  const [{ changes }] = transactOk(c.var.db, (t) => t.run(deleteAllCelebrations()))
  return c.json({ deleted: changes })
})
