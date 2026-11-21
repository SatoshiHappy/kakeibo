// テスト用のログインの証明。Worker の検証は本番と同じ道を通す(検証を外す切り替えは作らない。基盤 §3.2)。
// 公開鍵は「チームのドメイン + /cdn-cgi/access/certs」への fetch を差し替えて返す。
import { env } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose'
import { vi } from 'vitest'
import { app } from '../worker/app'

export const KID = 'test-key'
const keys = await generateKeyPair('RS256')
const otherKeys = await generateKeyPair('RS256')
const publicJwk = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }

export function serveTestCerts() {
  const certsUrl = `${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === certsUrl) return Response.json({ keys: [publicJwk] })
    return realFetch(input, init)
  })
}

type TokenOptions = {
  email?: string
  iss?: string
  aud?: string
  expiresIn?: string | number
  signWith?: 'test' | 'other'
}

export async function accessToken(opts: TokenOptions = {}) {
  const key: CryptoKey = opts.signWith === 'other' ? otherKeys.privateKey : keys.privateKey
  return new SignJWT({ email: opts.email ?? 'alice@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(opts.iss ?? env.ACCESS_TEAM_DOMAIN)
    .setAudience(opts.aud ?? env.ACCESS_AUD)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(key)
}

export const ORIGIN = 'http://kakeibo.test'

/** ブラウザと同じく、状態を変える要求には同じオリジンの Origin を付ける(テストで上書きできる)。 */
export function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (!headers.has('origin')) headers.set('origin', ORIGIN)
  return app.request(`${ORIGIN}${path}`, { ...init, headers }, env)
}

/** 時計を at に合わせて fn を呼ぶ(口が記録する時刻を過去・先にする。表の時刻を書き換えない)。Date だけを偽にし、待ちの関数は本物のまま */
export async function atTime<T>(at: Date | string, fn: () => T | Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at)
  try {
    return await fn()
  } finally {
    vi.useRealTimers()
  }
}
