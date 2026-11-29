// 入口の判定(基盤の表 HD)を行ごとに通す。世帯をまたぐ行(HD3〜HD7)は test/households.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { front } from '../worker/front'
import type { Bindings } from '../worker/types'
import { accessToken, ORIGIN, request, serveTestCerts, workerEnv } from './helpers'
import { addUser } from './db'
import { contracts } from '../shared/contracts'

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
})

async function withToken(token: string | undefined, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (token !== undefined) headers.set('cf-access-jwt-assertion', token)
  return request('/api/me', { ...init, headers })
}

describe('HD1 JWT の検証に失敗 → 401(世帯の対応・CSRF はどれでも)', () => {
  it('ヘッダーが無い', async () => {
    expect((await withToken(undefined)).status).toBe(401)
  })
  it('別の鍵で署名されている', async () => {
    expect((await withToken(await accessToken({ signWith: 'other' }))).status).toBe(401)
  })
  it('iss が違う', async () => {
    expect((await withToken(await accessToken({ iss: 'https://evil.cloudflareaccess.com' }))).status).toBe(401)
  })
  it('aud が違う', async () => {
    expect((await withToken(await accessToken({ aud: 'other-app' }))).status).toBe(401)
  })
  it('期限が切れている', async () => {
    const past = Math.floor(Date.now() / 1000) - 60
    expect((await withToken(await accessToken({ expiresIn: past }))).status).toBe(401)
  })
  it('形が壊れている', async () => {
    expect((await withToken('not-a-jwt')).status).toBe(401)
  })
  it('契約の対応表の全部の API(メソッド + パス)が、証明の無い要求を 401 で断る(認証の外に置いた API を落とす。M-6)', async () => {
    const keys = Object.keys(contracts)
    expect(keys.length).toBeGreaterThan(40)
    const passed: string[] = []
    for (const key of keys) {
      const [method, path] = key.split(' ') as [string, string]
      const res = await request(path.replace(/:[a-zA-Z]+/g, '1'), { method, headers: { origin: ORIGIN } })
      if (res.status !== 401) passed.push(`${key} → ${res.status}`)
    }
    expect(passed).toEqual([])
  })
  it('利用者の表に無いメールでも 401 が先(優先順)', async () => {
    const token = await accessToken({ email: 'stranger@example.com', aud: 'other-app' })
    expect((await withToken(token)).status).toBe(401)
  })
})

describe('HD4 JWT は正しいが世帯の対応に無い → 403', () => {
  it('知らないメール', async () => {
    const res = await withToken(await accessToken({ email: 'stranger@example.com' }))
    expect(res.status).toBe(403)
  })
  it('CSRF の検査に外れる要求でも 403(利用者の表が先)', async () => {
    const res = await request('/api/me', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': await accessToken({ email: 'stranger@example.com' }),
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example.com',
      },
      body: 'a=1',
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })
})

describe('HD8 世帯の DO の利用者の表にあるが、状態を変える要求で CSRF の検査に外れる → 403', () => {
  it('よそのオリジンからのフォームの POST', async () => {
    const res = await request('/api/me', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': await accessToken(),
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example.com',
        'sec-fetch-site': 'cross-site',
      },
      body: 'a=1',
    })
    expect(res.status).toBe(403)
  })
})

describe('HD9 世帯の DO の利用者の表にあり、CSRF に合う(または読むだけ)→ 通す', () => {
  it('GET はその利用者として扱われる', async () => {
    const res = await withToken(await accessToken())
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: 'alice@example.com', displayName: 'アリス' })
  })
  it('メールの大文字小文字をそろえて引く', async () => {
    const res = await withToken(await accessToken({ email: 'Alice@Example.com' }))
    expect(res.status).toBe(200)
  })
  it('同じオリジンからの状態を変える要求は CSRF を通る(存在しない口なので 404)', async () => {
    const res = await request('/api/me', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': await accessToken(),
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'http://kakeibo.test',
      },
      body: 'a=1',
    })
    expect(res.status).toBe(404)
  })
})

describe('応答の見出し', () => {
  it('断る応答(401)にも通る応答(200)にも nosniff・frame の禁止を付ける', async () => {
    for (const res of [await withToken(undefined), await withToken(await accessToken())]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    }
  })
})

describe('HD2 公開鍵を取れない', () => {
  // 鍵の控えはチームのドメインごとなので、まだ控えの無いドメインで確かめる
  const down = 'https://down.cloudflareaccess.example'
  const call = async () => {
    const headers = new Headers({ 'cf-access-jwt-assertion': await accessToken({ iss: down }), origin: ORIGIN })
    return front.request(`${ORIGIN}/api/me`, { headers }, workerEnv({ ACCESS_TEAM_DOMAIN: down } as unknown as Partial<Bindings>))
  }
  it('certs の口が 5xx なら 401 でなく 500(ログインし直しても直らないため)', async () => {
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === `${down}/cdn-cgi/access/certs`) return new Response('down', { status: 503 })
      return realFetch(input, init)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call()
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal' })
  })
})
