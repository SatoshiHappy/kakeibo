// Worker の入口(表 HD。基盤 §9.1・§9.3): JWT の検証 → 世帯の対応 → 凍結 → その世帯の今の DO に要求を渡す(JWT の後は forwardToHousehold。エージェント専用の入口 = 表 AG も使う)。
// API の本体(契約の版の照合・CSRF・ルーター)は DO の中のアプリ(worker/app.ts の buildApi)。DO が応答を返したら、そのまま返す
import { type Context, Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { verifiedEmail } from './auth'
import { CURRENT_STORES, parseHouseholdMap } from './domain/store'
import { storeStub } from './household-store'
import { withWritesFrozen } from './http/frozen'
import { STORE_USER_HEADER } from './http/via'
import { writesFrozen, type Bindings } from './types'

export const front = new Hono<{ Bindings: Bindings }>().basePath('/api')

// 応答の見出し(Worker が作る断りの応答にも付ける。DO の応答は DO の中のアプリが付ける)。
// WebSocket に切り替えた応答(GET /api/live の 101)には付けない(DO から受けた 101 の応答の見出しは書き換えられない = 書くと投げる)
const headersOf = secureHeaders()
front.use('*', async (c, next) => {
  await next()
  if (!c.res.webSocket) await headersOf(c, async () => {}) // 次へ進んだ後なので、見出しを付けるだけ
})

front.all('*', async (c) => {
  // HD1・HD2(公開鍵を取れないなどは投げて onError の 500)
  const email = await verifiedEmail(c.req.header('cf-access-jwt-assertion'), c.env.ACCESS_TEAM_DOMAIN, c.env.ACCESS_AUD)
  if (!email) return c.json({ error: 'unauthenticated' }, 401)
  return forwardToHousehold(c, email)
})

/**
 * 人(メール)を決めた要求を、表 HD の HD3〜HD9 で世帯の今の DO に渡す(公開の入口と、エージェント専用の入口 = 表 AG の AG4 が共に使う)。
 * DO が応答を返したら、そのまま返す
 */
export async function forwardToHousehold(c: Context<{ Bindings: Bindings }>, email: string): Promise<Response> {
  // HD3
  const map = parseHouseholdMap(c.env.HOUSEHOLD_MAP)
  if (!map) {
    console.error('household_map_invalid')
    return c.json({ error: 'internal' }, 500)
  }
  // HD4
  const key = map.get(email)
  if (!key) return c.json({ error: 'forbidden' }, 403)
  // HD5
  const frozen = writesFrozen(c.env)
  if (frozen && c.req.method !== 'GET' && c.req.method !== 'HEAD') return withWritesFrozen(c.json({ error: 'writes_frozen' }, 503))
  // ログインした人は必ず上書きして渡す(画面が付けた値を効かせない = 基盤 §9.1)
  const headers = new Headers(c.req.raw.headers)
  headers.set(STORE_USER_HEADER, email)
  let res: Response
  try {
    res = await storeStub(c.env, CURRENT_STORES[key]).fetch(new Request(c.req.raw, { headers }))
  } catch (e) {
    // HD6(中身は出さず、種類と世帯のキーだけを記録する)
    console.error('household_do_failed', key, e instanceof Error ? e.name : 'unknown')
    return c.json({ error: 'internal' }, 500)
  }
  // WebSocket(GET /api/live の 101)は作り直さずに返す(作り直すと WebSocket が落ちる。公式の例も DO の応答をそのまま返す)
  if (res.webSocket) return res
  // HD7〜HD9 と DO の中の応答はそのまま返す(凍結の間は読む応答にも見出し = 表 K の K9)
  return frozen ? withWritesFrozen(res) : new Response(res.body, res)
}

front.onError((err, c) => {
  console.error('unhandled', err.name)
  return c.json({ error: 'internal' }, 500)
})
