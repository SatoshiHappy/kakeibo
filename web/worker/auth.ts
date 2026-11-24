// API の入口の判定。正本: docs/設計/基盤.md §3.1・§3.2
// 結果の優先順: JWT の検証(401・500)→ 世帯の引きの失敗(500)→ 見つかった数(403・500)→ CSRF の検査(403)→ 通す
import type { MiddlewareHandler } from 'hono'
import { csrf } from 'hono/csrf'
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { lookupHousehold } from './households'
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

async function verifiedEmail(token: string | undefined, teamDomain: string, aud: string) {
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

export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const email = await verifiedEmail(
    c.req.header('cf-access-jwt-assertion'),
    c.env.ACCESS_TEAM_DOMAIN,
    c.env.ACCESS_AUD,
  )
  if (!email) return c.json({ error: 'unauthenticated' }, 401)

  // 3〜5 行(基盤 §3.3: ログインした人の世帯の D1 を選ぶ。口はこの D1 だけを使う)
  const found = await lookupHousehold(c.env, email)
  if (found.kind === 'failed') return c.json({ error: 'household_lookup_failed' }, 500)
  if (found.kind === 'none') return c.json({ error: 'forbidden' }, 403)
  if (found.kind === 'conflict') return c.json({ error: 'household_conflict' }, 500)

  c.set('user', found.user)
  c.set('db', found.household.db)
  return csrfCheck(c, next)
}
