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

/**
 * 時計を at に合わせて fn を呼ぶ(口が記録する時刻を過去・先にする。表の時刻を書き換えない)。Date だけを偽にし、待ちの関数は本物のまま。
 * 前提: ログインの証明は本物の時刻で作り、有効は 1 時間(accessToken の expiresIn)。偽の時計で 1 時間より先にすると切れて 401 になる。
 * 検証は発行の時刻(iat)の古さを見ない(worker/auth.ts)。先へ 1 時間を超えて進めるか iat の古さを見るようにしたら、証明を at で作り直す。
 * 口が応答を返した後に回す処理(waitUntil など)は本物の時刻で記録する。偽の時計の中から呼ばない(入れ子にすると外の偽の時計を外すので断る)
 */
export async function atTime<T>(at: Date | string, fn: () => T | Promise<T>): Promise<T> {
  if (vi.isFakeTimers()) throw new Error('atTime: もう偽の時計の中にいる')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at)
  try {
    return await fn()
  } finally {
    vi.useRealTimers()
  }
}

/** 支出の今の版(PUT の baseUpdatedAt に渡す)。口(GET /api/expenses/:id)の updatedAt を読む */
export async function versionOf(id: number, token: string) {
  const res = await request(`/api/expenses/${id}`, { headers: { 'cf-access-jwt-assertion': token } })
  if (res.status !== 200) throw new Error(`versionOf: ${res.status}`)
  return (await res.json<{ updatedAt: string }>()).updatedAt
}

/** 明細の CSV の 1 行(楽天カードの形)。shop・fee・payment は省けば既定 */
export type StatementLine = { date: string; shop?: string; amount: number | '-'; fee?: number; payment?: string }

/** 楽天カードの明細の CSV(billingMonth = 見出しの「◯月支払金額」の月。YYYY-MM) */
export function statementCsv(lines: StatementLine[], billingMonth: string) {
  const m = Number(billingMonth.slice(5, 7))
  const header = `"利用日","利用店名・商品名","利用者","支払方法","利用金額","手数料/利息","支払総額","${m}月支払金額","当月請求額","${(m % 12) + 1}月繰越残高","新規サイン"`
  return [
    header,
    ...lines.map(
      (l) =>
        `"${l.date.replace(/-/g, '/')}","${l.shop ?? 'ショップ'}","本人","${l.payment ?? '1回払い'}","${l.amount}","${l.fee ?? 0}","${l.amount}","${l.amount}","${l.amount}","0","*"`,
    ),
  ].join('\n')
}

/** レシートの写真 1 枚で下書きを作る(口で。中身は JPEG の始まりと終わりだけ)。下書きの id を返す */
export async function uploadReceipt(token: string, clientRequestId: string) {
  const form = new FormData()
  form.set('clientRequestId', clientRequestId)
  form.append('images', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'r.jpg', { type: 'image/jpeg' }))
  const res = await request('/api/receipts', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
  if (res.status !== 201) throw new Error(`receipt upload: ${res.status}`)
  return (await res.json<{ id: number }>()).id
}
