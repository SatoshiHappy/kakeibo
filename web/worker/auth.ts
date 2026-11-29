// 入口の判定の部品。正本: docs/設計/基盤.md 表 HD(Worker の側 = worker/front.ts が JWT の検証を使う。DO の側 = storeEntry・opsEntry)
import type { MiddlewareHandler } from 'hono'
import { csrf } from 'hono/csrf'
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { transactOk, type StoreDb } from './db/run'
import { userByEmail } from './db/users'
import { STORE_USER_HEADER } from './http/via'
import type { AppEnv } from './types'

const jwksByTeamDomain = new Map<string, JWTVerifyGetKey>()

/** 証明の側の誤り(jose の code)。これ以外の失敗(公開鍵を取れない等)は 401 にしない */
const TOKEN_ERRORS = new Set<string>([
  'ERR_JWS_INVALID',
  'ERR_JWT_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_EXPIRED',
  'ERR_JWKS_NO_MATCHING_KEY',
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
  'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED',
])

function jwksFor(teamDomain: string): JWTVerifyGetKey {
  let jwks = jwksByTeamDomain.get(teamDomain)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`))
    jwksByTeamDomain.set(teamDomain, jwks)
  }
  return jwks
}

export async function verifiedEmail(token: string | undefined, teamDomain: string, aud: string) {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, jwksFor(teamDomain), {
      issuer: teamDomain,
      audience: aud,
    })
    return typeof payload.email === 'string' ? payload.email.toLowerCase() : null
  } catch (e) {
    // 証明そのものの誤り(形・署名・iss・aud・期限・合う鍵が無い)は 401。理由は応答に出さない
    if (e instanceof errors.JOSEError && TOKEN_ERRORS.has(e.code)) return null
    // 公開鍵を取れない(時間切れ・5xx・壊れた応答・通信の失敗)はサーバーの障害なので 500 にする(基盤 §3.1。ログインし直しても直らない)
    throw e
  }
}

const csrfCheck = csrf()

/**
 * DO の入口(表 HD の HD7〜HD9 の DO の側): 見出しのメールで DO の users を引き、無ければ 403。あれば CSRF の検査へ
 * (JWT の検証・世帯の選び・凍結は Worker が先に済ませる)
 */
export const storeEntry =
  (db: StoreDb): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const email = c.req.header(STORE_USER_HEADER)?.toLowerCase()
    const user = email ? transactOk(db, (t) => t.first(userByEmail(email))) : null
    if (!user) return c.json({ error: 'forbidden' }, 403)
    c.set('user', user)
    c.set('db', db)
    return csrfCheck(c, next)
  }

/** 運用のアプリの入口(表 OW の OW9): 運用だけの API(/api/ops/*)は利用者を要らない(DO のストレージだけを入れる)。ほかは DO の入口と同じ */
export const opsEntry = (db: StoreDb): MiddlewareHandler<AppEnv> => {
  const store = storeEntry(db)
  return async (c, next) => {
    if (!c.req.path.startsWith('/api/ops/')) return store(c, next)
    c.set('db', db)
    return csrfCheck(c, next)
  }
}
