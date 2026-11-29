// 在庫の通知。設計書 表 N の各行・書いてから送る・送った応答の扱い(§1.16)と、購読の口(基盤 §7)
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alertLine, runStockAlerts } from '../worker/notify'
import { must } from '../shared/must'
import type { Bindings } from '../worker/types'
import { accessToken, atTime, request, serveTestCerts } from './helpers'
import { addUser, alertedAt, clearTables, withHouseholdDb, markAlerted, pushSubscriptions } from './db'

const NOW = new Date('2026-11-16T00:00:00Z') // 日本時間 11-16 9:00
const AT = '2026-11-15T00:00:00Z'
let token: string
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
let seq = 0

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// テストのたびに作る鍵(リポジトリに鍵を置かない)
const vapidPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
const vapidEnv: Bindings = {
  ...(env as Bindings),
  VAPID_PUBLIC_KEY: b64url((await crypto.subtle.exportKey('raw', vapidPair.publicKey)) as ArrayBuffer),
  VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey('jwk', vapidPair.privateKey)) as JsonWebKey).d!,
  VAPID_SUBJECT: 'mailto:test@example.com',
}

async function clientKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
  return {
    p256dh: b64url((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
    auth: b64url(crypto.getRandomValues(new Uint8Array(16))),
  }
}

async function subscribe(endpoint: string) {
  const res = await request('/api/push/subscriptions', json('PUT', { endpoint, keys: await clientKeys() }))
  expect(res.status).toBe(200)
}

/** 品物を作る。soon = 表 S でそろそろ買う(数 0・ペースなし = S1)、ok = まだある(数 1・ペースなし = S2) */
async function item(state: 'soon' | 'ok', opts: { alerted?: boolean; retired?: boolean } = {}) {
  const res = await atTime(AT, () => request('/api/stock', json('POST', { name: `通知${++seq}`, notifyDays: 7, count: state === 'soon' ? 0 : 1 })))
  expect(res.status).toBe(201)
  const { id } = await res.json<{ id: number }>()
  if (opts.retired) expect((await atTime(AT, () => request(`/api/stock/${id}`, json('PATCH', { retired: true })))).status).toBe(200)
  if (opts.alerted) await markAlerted(id, AT)
  return id
}

/** 通知の口を差し替える。送り先ごとに返す状態コード(関数なら投げる) */
function pushService(statuses: Record<string, number | (() => never)>) {
  const calls: { url: string; init: RequestInit }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    calls.push({ url, init: init! })
    const s = statuses[url]
    if (typeof s === 'function') return s()
    return new Response(null, { status: s ?? 201 })
  })
  return calls
}

afterEach(() => vi.restoreAllMocks())
beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('stock_moves', 'stock_items', 'push_subscriptions')
})

describe('表 N', () => {
  it('N1: そろそろ買う・未送信 → alerted_at を書き、全部の購読に 1 通で送る', async () => {
    const a = await item('soon')
    const b = await item('soon')
    await subscribe('https://push.example/a')
    await subscribe('https://push.example/b')
    const calls = pushService({})
    const run = await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))
    expect(run).toMatchObject({ alerted: [a, b], sent: 2 })
    expect(await alertedAt(a)).toBe('2026-11-16T00:00:00Z')
    expect(calls.map((c) => c.url)).toEqual(['https://push.example/a', 'https://push.example/b'])
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers['content-encoding']).toBe('aes128gcm')
    expect(headers.authorization).toMatch(/^vapid t=.+, k=/)
    expect(headers.ttl).toBe('86400')
  })
  it('N2: そろそろ買う・送信済み → 何もしない(送らない)', async () => {
    const a = await item('soon', { alerted: true })
    await subscribe('https://push.example/a')
    const calls = pushService({})
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [], cleared: [], sent: 0 })
    expect(await alertedAt(a)).toBe(AT)
    expect(calls).toHaveLength(0)
  })
  it('N3: まだある・送信済み → alerted_at を NULL に戻す(送らない)', async () => {
    const a = await item('ok', { alerted: true })
    await subscribe('https://push.example/a')
    const calls = pushService({})
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [], cleared: [a] })
    expect(await alertedAt(a)).toBeNull()
    expect(calls).toHaveLength(0)
  })
  it('N4: まだある・未送信 → 何もしない', async () => {
    const a = await item('ok')
    const calls = pushService({})
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [], cleared: [] })
    expect(await alertedAt(a)).toBeNull()
    expect(calls).toHaveLength(0)
  })
  it('やめた品物は掛けない(alerted_at もそのまま)', async () => {
    const a = await item('soon', { retired: true })
    const b = await item('ok', { retired: true, alerted: true })
    pushService({})
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [], cleared: [] })
    expect(await alertedAt(a)).toBeNull()
    expect(await alertedAt(b)).toBe(AT)
  })
  it('判定が 2 回走っても 2 通にならない(書いてから送る)', async () => {
    await item('soon')
    await subscribe('https://push.example/a')
    const calls = pushService({})
    await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))
    await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))
    expect(calls).toHaveLength(1)
  })
  it('R3 送るのを待つ間に 2 回目の判定と購読の取り消しが入っても 2 通にならず、購読をやめた宛先を消す後の tx は失敗しない', async () => {
    await item('soon')
    await subscribe('https://push.example/slow')
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let sending = () => {}
    const started = new Promise<void>((r) => (sending = r))
    const pushes: string[] = []
    // 宛先への送信だけを gate まで止める(ログインの証明の鍵の読みなど、ほかの通信は前の差し替え = serveTestCerts に渡す。
    // spyOn は同じ spy を返すので、globalThis.fetch を取っておくと自分を呼ぶ)
    const previous = must(vi.mocked(globalThis.fetch).getMockImplementation(), 'beforeEach の serveTestCerts が差し替えている')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.startsWith('https://push.example/')) return previous(input, init)
      pushes.push(url)
      sending()
      await gate
      return new Response(null, { status: 410 })
    })
    const first = withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))
    await started
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [], sent: 0 })
    expect((await request('/api/push/subscriptions', json('DELETE', { endpoint: 'https://push.example/slow' }))).status).toBe(204)
    release()
    expect(await first).toMatchObject({ removed: 1 })
    expect(pushes).toHaveLength(1)
    expect(await pushSubscriptions()).toEqual([])
  })
  it('購読が 0 でも N1 は書く', async () => {
    const a = await item('soon')
    pushService({})
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ alerted: [a], sent: 0 })
    expect(await alertedAt(a)).not.toBeNull()
  })
})

describe('送った応答の扱い', () => {
  it('404・410 は購読を消す。ほかの失敗と通信の失敗は記録だけで残す', async () => {
    await item('soon')
    for (const name of ['ok', 'gone404', 'gone410', 'err500', 'throw']) await subscribe(`https://push.example/${name}`)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    pushService({
      'https://push.example/gone404': 404,
      'https://push.example/gone410': 410,
      'https://push.example/err500': 500,
      'https://push.example/throw': () => {
        throw new TypeError('network')
      },
    })
    expect(await withHouseholdDb((db) => runStockAlerts(vapidEnv, db, NOW))).toMatchObject({ sent: 1, removed: 2, failed: 2 })
    expect((await pushSubscriptions()).map((r) => r.endpoint)).toEqual(['https://push.example/ok', 'https://push.example/err500', 'https://push.example/throw'])
  })
  it('VAPID の鍵が無ければ何も書かずに止める', async () => {
    const a = await item('soon')
    await expect(withHouseholdDb((db) => runStockAlerts({ ...vapidEnv, VAPID_PRIVATE_KEY: undefined }, db, NOW))).rejects.toThrow('vapid_not_configured')
    expect(await alertedAt(a)).toBeNull()
  })
})

describe('購読の口', () => {
  it('登録し、同じ送り先は鍵を書き換えて 1 行のまま。消すと無くなる', async () => {
    const k1 = await clientKeys()
    const k2 = await clientKeys()
    const endpoint = 'https://web.push.apple.com/abc'
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint, keys: k1 }))).status).toBe(200)
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint, keys: k2 }))).status).toBe(200)
    expect((await pushSubscriptions()).map((r) => r.p256dh)).toEqual([k2.p256dh])
    expect((await request('/api/push/subscriptions', json('DELETE', { endpoint }))).status).toBe(204)
    expect(await pushSubscriptions()).toEqual([])
  })
  it('https でない送り先・鍵が無いは 400', async () => {
    const keys = await clientKeys()
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint: 'http://x.example/a', keys }))).status).toBe(400)
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint: 'https://x.example/a' }))).status).toBe(400)
  })
  it('公開鍵を返す', async () => {
    const res = await request('/api/push/key', { headers: { 'cf-access-jwt-assertion': token } })
    expect(await res.json()).toEqual({ publicKey: env.VAPID_PUBLIC_KEY })
  })
  it('ログインしていなければ 401(§3.1 の判定が掛かる)', async () => {
    expect((await request('/api/push/subscriptions', { method: 'PUT', body: '{}' })).status).toBe(401)
  })
})

describe('通知の本文の 1 行(画面の文言と同じ)', () => {
  const item = (daysLeft: number | null) =>
    ({
      name: '洗剤',
      status: { state: 'soon', forecast: daysLeft === null ? null : { paceDays: 10, runOutOn: '2026-11-20', daysLeft } },
    }) as unknown as Parameters<typeof alertLine>[0]
  it('あと 0 日・1 日はそのまま、過ぎた(-1)は「なくなる日を過ぎた」、予測なしは「残り 0」', () => {
    expect(alertLine(item(1))).toBe('洗剤(あと1日)')
    expect(alertLine(item(0))).toBe('洗剤(あと0日)')
    expect(alertLine(item(-1))).toBe('洗剤(なくなる日を過ぎた)')
    expect(alertLine(item(null))).toBe('洗剤(残り 0)')
  })
})
