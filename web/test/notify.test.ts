// 通知の送り方(§1.16。送った応答の扱い)と、購読の口(基盤 §7)。送る判定は ToDo の完了の通知(表 TT = test/todos.test.ts)。
// 在庫の通知は 2026-12-03 に在庫の機能と一緒に消した(ToDo で代わる)ので、送り方の確かめは ToDo の完了の通知で行う
import { env } from 'cloudflare:workers'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendTodoDoneNotice } from '../worker/notify'
import { must } from '../shared/must'
import type { Bindings } from '../worker/types'
import type { Res } from '../shared/contracts'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables, withHouseholdDb, pushSubscriptions } from './db'
import { pushClientKeys, TEST_VAPID } from './push'

let token: string
let me: number
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const vapidEnv: Bindings = { ...(env as Bindings), ...TEST_VAPID }

async function subscribe(endpoint: string) {
  const res = await request('/api/push/subscriptions', json('PUT', { endpoint, keys: await pushClientKeys() }))
  expect(res.status).toBe(200)
}

/**
 * 完了したら自分に知らせる ToDo を 1 つ足し、ほかの家族(bob)が完了にする(送るのは sendTodoDoneNotice。口の中の DO は鍵が無いので送らずに記録だけする)
 */
async function doneTodoForMe() {
  const res = await request('/api/todos', json('POST', { title: '牛乳', category: 'shop', dueOn: null, priority: false, memo: null, notifyTo: [me] }))
  expect(res.status).toBe(201)
  const { id } = await res.json<{ id: number }>()
  const bob = await accessToken({ email: 'bob@example.com' })
  const done = await request(`/api/todos/${id}/done`, { method: 'PUT', headers: { 'cf-access-jwt-assertion': bob, 'content-type': 'application/json' }, body: JSON.stringify({ done: true }) })
  expect(done.status).toBe(200)
  return id
}

/** 通知の口を差し替える。送り先ごとに返す状態コード(関数なら投げる)。ほかの通信(ログインの証明の鍵)は前の差し替えに渡す */
function pushService(statuses: Record<string, number | (() => never)>) {
  const calls: { url: string; init: RequestInit | undefined }[] = []
  const previous = must(vi.mocked(globalThis.fetch).getMockImplementation(), 'beforeEach の serveTestCerts が差し替えている')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://push.example/')) return previous(input, init)
    calls.push({ url, init })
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
  await addUser('bob@example.com')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  token = await accessToken()
  await clearTables('todo_recipients', 'todos', 'push_subscriptions')
  const members = (await (await request('/api/home?month=2026-12', json('GET', undefined))).json<Res<'GET /api/home'>>()).members
  const alice = members.find((m) => m.isMe)
  assert(alice)
  me = alice.id
})

describe('送った応答の扱い', () => {
  it('Web Push は aes128gcm で暗号化し、VAPID の証明と TTL 1 日を付けて送る(基盤 §7)', async () => {
    await subscribe('https://push.example/ok')
    const id = await doneTodoForMe()
    const calls = pushService({})
    expect(await withHouseholdDb((db) => sendTodoDoneNotice(vapidEnv, db, id))).toEqual({ sent: 1, removed: 0, failed: 0 })
    expect(calls.map((c) => c.url)).toEqual(['https://push.example/ok'])
    const init = calls[0]?.init
    assert(init?.headers)
    const headers = new Headers(init.headers)
    expect(headers.get('content-encoding')).toBe('aes128gcm')
    expect(headers.get('authorization')).toMatch(/^vapid t=.+, k=/)
    expect(headers.get('ttl')).toBe('86400')
  })
  it('404・410 は購読を消す。ほかの失敗と通信の失敗は記録だけで残す', async () => {
    for (const name of ['ok', 'gone404', 'gone410', 'err500', 'throw']) await subscribe(`https://push.example/${name}`)
    const id = await doneTodoForMe()
    pushService({
      'https://push.example/gone404': 404,
      'https://push.example/gone410': 410,
      'https://push.example/err500': 500,
      'https://push.example/throw': () => {
        throw new TypeError('network')
      },
    })
    expect(await withHouseholdDb((db) => sendTodoDoneNotice(vapidEnv, db, id))).toEqual({ sent: 1, removed: 2, failed: 2 })
    expect((await pushSubscriptions()).map((r) => r.endpoint)).toEqual(['https://push.example/ok', 'https://push.example/err500', 'https://push.example/throw'])
  })
  it('送る先があるのに VAPID の鍵が無ければ投げる(DO が記録する)。送る先が無ければ鍵を見ない', async () => {
    const noKey = { ...vapidEnv, VAPID_PRIVATE_KEY: undefined }
    const id = await doneTodoForMe()
    expect(await withHouseholdDb((db) => sendTodoDoneNotice(noKey, db, id))).toEqual({ sent: 0, removed: 0, failed: 0 })
    await subscribe('https://push.example/ok')
    await expect(withHouseholdDb((db) => sendTodoDoneNotice(noKey, db, id))).rejects.toThrow('vapid_not_configured')
  })
  it('R3 送るのを待つ間に購読の取り消しが入っても、購読をやめた宛先を消す後の tx は失敗しない', async () => {
    await subscribe('https://push.example/slow')
    const id = await doneTodoForMe()
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let sending = () => {}
    const started = new Promise<void>((r) => (sending = r))
    const pushes: string[] = []
    const previous = must(vi.mocked(globalThis.fetch).getMockImplementation(), 'beforeEach の serveTestCerts が差し替えている')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.startsWith('https://push.example/')) return previous(input, init)
      pushes.push(url)
      sending()
      await gate
      return new Response(null, { status: 410 })
    })
    const first = withHouseholdDb((db) => sendTodoDoneNotice(vapidEnv, db, id))
    await started
    expect((await request('/api/push/subscriptions', json('DELETE', { endpoint: 'https://push.example/slow' }))).status).toBe(204)
    release()
    expect(await first).toMatchObject({ removed: 1 })
    expect(pushes).toHaveLength(1)
    expect(await pushSubscriptions()).toEqual([])
  })
})

describe('購読の口', () => {
  it('登録し、同じ送り先は鍵を書き換えて 1 行のまま。消すと無くなる', async () => {
    const k1 = await pushClientKeys()
    const k2 = await pushClientKeys()
    const endpoint = 'https://web.push.apple.com/abc'
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint, keys: k1 }))).status).toBe(200)
    expect((await request('/api/push/subscriptions', json('PUT', { endpoint, keys: k2 }))).status).toBe(200)
    expect((await pushSubscriptions()).map((r) => r.p256dh)).toEqual([k2.p256dh])
    expect((await request('/api/push/subscriptions', json('DELETE', { endpoint }))).status).toBe(204)
    expect(await pushSubscriptions()).toEqual([])
  })
  it('https でない送り先・鍵が無いは 400', async () => {
    const keys = await pushClientKeys()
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

