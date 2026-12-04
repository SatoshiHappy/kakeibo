// 家族の ToDo の口(要求.md「家族の ToDo」・見た目.md §6 表 TF の TF3)と通知(足した後の判定・Alarm・宛先)・開いている画面への知らせ
import { env } from 'cloudflare:workers'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { deliverTodoNotices } from '../worker/notify'
import { LIVE_MAX_MS } from '../worker/household-store'
import type { Bindings } from '../worker/types'
import type { Res } from '../shared/contracts'
import { accessToken, atTime as atClock, request, serveTestCerts } from './helpers'
import { addUser, clearTables, householdAlarm, runHouseholdAlarm, todoRecipientCount, withHouseholdDb } from './db'
import { withStoreEnv } from './store-db'
import { pushClientKeys, TEST_VAPID } from './push'

let token: string
const auth = () => ({ 'cf-access-jwt-assertion': token })
const json = (method: string, body: unknown) => ({ method, headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
const base = { title: '牛乳を買う', category: 'shop', dueOn: null, priority: false, memo: null, notify: null }

async function home() {
  const res = await request('/api/home?month=2026-12', { headers: auth() })
  expect(res.status).toBe(200)
  return res.json<Res<'GET /api/home'>>()
}
async function add(body: Record<string, unknown> = {}) {
  const res = await request('/api/todos', json('POST', { ...base, ...body }))
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}
const shown = async (id: number) => (await home()).todos.find((t) => t.id === id)
/** 時刻を固定して口を呼ぶ(ログインの証明はその時刻で作り直す = 今より先の時刻でも期限が切れない。終わったら前の証明に戻す) */
async function atTime<T>(at: string, fn: () => Promise<T>): Promise<T> {
  const before = token
  return atClock(at, async () => {
    token = await accessToken()
    try {
      return await fn()
    } finally {
      token = before
    }
  })
}

const vapidEnv: Bindings = { ...(env as Bindings), ...TEST_VAPID }
async function subscribe(as: string, endpoint: string) {
  const keys = await pushClientKeys()
  const t = await accessToken({ email: as })
  const res = await request('/api/push/subscriptions', { method: 'PUT', headers: { 'cf-access-jwt-assertion': t, 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, keys }) })
  expect(res.status).toBe(200)
}
/** 通知の口を差し替えて、送った宛先を記録する(ログインの証明の鍵の読みは前の差し替えに渡す) */
function pushService() {
  const urls: string[] = []
  const original = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://push.example/')) return original(input, init)
    urls.push(url)
    return new Response(null, { status: 201 })
  })
  return urls
}
let me: { id: number; bob: number }

afterEach(() => vi.restoreAllMocks())
beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', '妻')
  await addUser('bob@example.com', '夫')
  token = await accessToken()
  await clearTables('todo_recipients', 'todos', 'push_subscriptions')
  const members = (await home()).members
  const alice = members.find((m) => m.isMe)
  const bob = members.find((m) => m.name === '夫')
  assert(alice && bob)
  me = { id: alice.id, bob: bob.id }
})

describe('足す・直す・完了・消す', () => {
  it('足した ToDo がホームに出る(通知しないなら notify は null)・家族は自分の印と通知を受け取れるかを持つ', async () => {
    const id = await add({ title: '  保険の書類を出す ', category: 'paper', dueOn: '2026-12-15', priority: true, memo: null })
    expect(await shown(id)).toMatchObject({ title: '保険の書類を出す', category: 'paper', dueOn: '2026-12-15', priority: true, doneAt: null, notify: null })
    await subscribe('bob@example.com', 'https://push.example/bob')
    const members = (await home()).members
    expect(members.find((m) => m.id === me.id)).toMatchObject({ name: '妻', isMe: true, canNotify: false })
    expect(members.find((m) => m.id === me.bob)).toMatchObject({ name: '夫', isMe: false, canNotify: true })
  })
  it('入力を断る: 空のやること・101 字・知らないカテゴリ・ない日付・宛先が空', async () => {
    for (const body of [{ title: '  ' }, { title: 'あ'.repeat(101) }, { category: 'fun' }, { dueOn: '2026-02-30' }, { notify: { to: [], at: null } }]) {
      expect((await request('/api/todos', json('POST', { ...base, ...body }))).status, JSON.stringify(body)).toBe(400)
    }
    expect((await request('/api/todos', json('POST', { ...base, title: 'あ'.repeat(100) }))).status).toBe(201)
  })
  it('家族でない宛先は unknown_member で断り、何も書かない', async () => {
    const res = await request('/api/todos', json('POST', { ...base, notify: { to: [me.bob, 99999], at: null } }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'unknown_member' })
    expect((await home()).todos).toEqual([])
  })
  it('直すのは やること・カテゴリ・期限・優先だけ(通知は変えない)', async () => {
    const id = await add({ notify: { to: [me.bob], at: '2030-01-01T00:00:00Z' } })
    const res = await request(`/api/todos/${id}`, json('PATCH', { title: '牛乳 2 本', category: 'chore', dueOn: '2026-12-10', priority: true, memo: null }))
    expect(res.status).toBe(200)
    expect(await shown(id)).toMatchObject({ title: '牛乳 2 本', category: 'chore', dueOn: '2026-12-10', priority: true, notify: { to: [me.bob], at: '2030-01-01T00:00:00Z', sent: false } })
  })
  it('詳細: 前後の空白を外して残し、空にすると null(何も書かない)。1001 字は断る。省くと null', async () => {
    const id = await add({ memo: '  無印の 2 合用\n引き出しに入る大きさ ' })
    expect(await shown(id)).toMatchObject({ memo: '無印の 2 合用\n引き出しに入る大きさ' })
    expect((await request(`/api/todos/${id}`, json('PATCH', { title: '牛乳を買う', category: 'shop', dueOn: null, priority: false, memo: '   ' }))).status).toBe(200)
    expect(await shown(id)).toMatchObject({ memo: null })
    expect((await request('/api/todos', json('POST', { ...base, memo: 'あ'.repeat(1001) }))).status).toBe(400)
    // 省いた体(MCP・詳細の欄の前の版)は null として足す
    const { memo: _, ...noMemo } = base
    const res = await request('/api/todos', json('POST', noMemo))
    expect(res.status).toBe(201)
    const { id: plain } = await res.json<{ id: number }>()
    expect(await shown(plain)).toMatchObject({ memo: null })
  })
  it('無い ToDo を直す・完了にする・消すと not_found', async () => {
    expect((await request('/api/todos/99999', json('PATCH', { title: 'x', category: 'shop', dueOn: null, priority: false, memo: null }))).status).toBe(404)
    expect((await request('/api/todos/99999/done', json('PUT', { done: true }))).status).toBe(404)
    expect((await request('/api/todos/99999', { method: 'DELETE', headers: auth() })).status).toBe(404)
  })
  it('完了は最初の時刻を残し(2 回目で数え始めを動かさない)、戻すと消える', async () => {
    const id = await add()
    await atTime('2026-12-03T01:00:00Z', () => request(`/api/todos/${id}/done`, json('PUT', { done: true })))
    await atTime('2026-12-03T02:00:00Z', () => request(`/api/todos/${id}/done`, json('PUT', { done: true })))
    expect((await atTime('2026-12-03T03:00:00Z', () => shown(id)))?.doneAt).toBe('2026-12-03T01:00:00Z')
    await request(`/api/todos/${id}/done`, json('PUT', { done: false }))
    expect((await shown(id))?.doneAt).toBeNull()
  })
  it('消すと宛先も一緒に消え、ホームに出ない', async () => {
    const id = await add({ notify: { to: [me.id, me.bob], at: '2030-01-01T00:00:00Z' } })
    expect(await todoRecipientCount()).toBe(2)
    expect((await request(`/api/todos/${id}`, { method: 'DELETE', headers: auth() })).status).toBe(204)
    expect(await todoRecipientCount()).toBe(0)
    expect(await shown(id)).toBeUndefined()
  })
})

describe('表 TF(完了から 24 時間)', () => {
  const DONE = '2026-12-03T01:00:00Z'
  async function doneAt() {
    const id = await add()
    await atTime(DONE, () => request(`/api/todos/${id}/done`, json('PUT', { done: true })))
    return id
  }
  it('TF2 完了から 24 時間未満(23:59:59)は出す', async () => {
    const id = await doneAt()
    expect(await atTime('2026-12-04T00:59:59Z', () => shown(id))).toMatchObject({ doneAt: DONE })
  })
  it('TF3 完了からちょうど 24 時間は出さない', async () => {
    const id = await doneAt()
    expect(await atTime('2026-12-04T01:00:00Z', () => shown(id))).toBeUndefined()
  })
  it('TF3 完了から 24 時間 1 秒も出さない・まだのものは何日たっても出す', async () => {
    const id = await doneAt()
    const open = await add()
    const later = await atTime('2026-12-04T01:00:01Z', () => home())
    expect(later.todos.map((t) => t.id)).toEqual([open])
    expect(id).not.toBe(open)
  })
})

describe('通知', () => {
  it('TT3 今すぐ: 時刻は足した時刻。宛先の購読にだけ、足した人の名前で送り、2 回判定しても 1 通', async () => {
    await subscribe('bob@example.com', 'https://push.example/bob')
    await subscribe('alice@example.com', 'https://push.example/alice')
    const id = await atTime('2026-12-03T01:00:00Z', () => add({ notify: { to: [me.bob], at: null } }))
    expect((await shown(id))?.notify).toEqual({ to: [me.bob], at: '2026-12-03T01:00:00Z', sent: false })
    const urls = pushService()
    const run = await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-03T01:00:01Z')))
    expect(run).toMatchObject({ notified: [id], skipped: [], sent: 1, next: null })
    expect(urls).toEqual(['https://push.example/bob'])
    expect((await shown(id))?.notify?.sent).toBe(true)
    await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-03T01:00:02Z')))
    expect(urls).toHaveLength(1)
  })
  it('TT5 送った後に完了して戻しても、送り直さない(送った印のある通知はどの時刻・状態でも何もしない)', async () => {
    await subscribe('bob@example.com', 'https://push.example/bob')
    const id = await atTime('2026-12-03T01:00:00Z', () => add({ notify: { to: [me.bob], at: null } }))
    const urls = pushService()
    await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-03T01:00:01Z')))
    expect(urls).toHaveLength(1)
    await request(`/api/todos/${id}/done`, json('PUT', { done: true }))
    await request(`/api/todos/${id}/done`, json('PUT', { done: false }))
    expect(await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-03T02:00:00Z')))).toMatchObject({ notified: [], skipped: [], sent: 0 })
    expect(urls).toHaveLength(1)
    expect((await shown(id))?.notify?.sent).toBe(true)
  })
  it('過去の時刻を選んだら足した時刻にする(今すぐと同じ)', async () => {
    const id = await atTime('2026-12-03T01:00:00Z', () => add({ notify: { to: [me.bob], at: '2026-12-01T00:00:00Z' } }))
    expect((await shown(id))?.notify?.at).toBe('2026-12-03T01:00:00Z')
  })
  it('TT2 時刻の前は送らず次の時刻を返す・TT3 時刻が来たら送る・TT4 完了したものは送らずに通知を取り消す(完了を戻しても送らない)', async () => {
    await subscribe('bob@example.com', 'https://push.example/bob')
    const a = await atTime('2026-12-03T01:00:00Z', () => add({ title: 'a', notify: { to: [me.bob], at: '2026-12-05T11:00:00Z' } }))
    const b = await atTime('2026-12-03T01:00:00Z', () => add({ title: 'b', notify: { to: [me.bob], at: '2026-12-06T11:00:00Z' } }))
    const c = await atTime('2026-12-03T01:00:00Z', () => add({ title: 'c', notify: { to: [me.bob], at: '2026-12-05T11:00:00Z' } }))
    await request(`/api/todos/${c}/done`, json('PUT', { done: true }))
    const urls = pushService()
    expect(await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-05T10:59:59Z')))).toMatchObject({ notified: [], next: '2026-12-05T11:00:00Z' })
    expect(urls).toEqual([])
    expect(await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-05T11:00:00Z')))).toMatchObject({ notified: [a], skipped: [c], sent: 1, next: '2026-12-06T11:00:00Z' })
    expect(b).toBeGreaterThan(a)
    expect((await shown(a))?.notify?.sent).toBe(true)
    expect((await shown(c))?.notify).toBeNull()
    expect(await todoRecipientCount()).toBe(2) // a・b の宛先だけ残る
    // 完了を戻しても、取り消した通知は送らない
    await request(`/api/todos/${c}/done`, json('PUT', { done: false }))
    expect(await withHouseholdDb((db) => deliverTodoNotices(vapidEnv, db, new Date('2026-12-05T12:00:00Z')))).toMatchObject({ notified: [], skipped: [] })
  })
  it('足した後、まだの通知の一番早い時刻に Alarm を掛ける(鍵が無くて送れなくても掛ける)。TT1 通知しない ToDo だけなら外す', async () => {
    const id = await add({ notify: { to: [me.bob], at: '2030-01-01T00:00:00Z' } })
    expect(await householdAlarm()).toBe(Date.parse('2030-01-01T00:00:00Z'))
    await add({ notify: { to: [me.bob], at: '2029-06-01T00:00:00Z' } })
    expect(await householdAlarm()).toBe(Date.parse('2029-06-01T00:00:00Z'))
    await clearTables('todo_recipients', 'todos')
    expect(id).toBeGreaterThan(0)
    await add()
    expect(await householdAlarm()).toBeNull()
  })
  it('送れなかったら(鍵が無い)、過ぎた時刻でなく 15 分後に掛け直す。Alarm で送れなくても投げずに 15 分後に掛け直す', async () => {
    const RETRY = 15 * 60 * 1000
    const before = Date.now()
    await add({ notify: { to: [me.bob], at: null } })
    const first = await householdAlarm()
    expect(first).toBeGreaterThanOrEqual(before + RETRY)
    expect(first).toBeLessThanOrEqual(Date.now() + RETRY)
    const beforeAlarm = Date.now()
    expect(await runHouseholdAlarm()).toBe(true)
    const again = await householdAlarm()
    expect(again).toBeGreaterThanOrEqual(beforeAlarm + RETRY)
    expect(again).toBeLessThanOrEqual(Date.now() + RETRY)
  })
})

describe('開いている画面への知らせ', () => {
  it('ToDo を書くと、つないでいる画面に todos を送る(読む要求では送らない)', async () => {
    const res = await request('/api/live', { headers: { ...auth(), upgrade: 'websocket' } })
    expect(res.status).toBe(101)
    const ws = res.webSocket
    assert(ws)
    const got: string[] = []
    ws.accept()
    ws.addEventListener('message', (e) => got.push(String(e.data)))
    await home()
    const id = await add()
    await request(`/api/todos/${id}/done`, json('PUT', { done: true }))
    await vi.waitFor(() => expect(got).toEqual(['todos', 'todos']))
    ws.close()
  })
  it('ほかのサイトの頁(Origin が違う)からは 403。凍結の間もつなげる(読むだけの口)', async () => {
    expect((await request('/api/live', { headers: { ...auth(), upgrade: 'websocket', origin: 'https://evil.example' } })).status).toBe(403)
    const res = await withStoreEnv({ WRITES_FROZEN: '1' }, () => request('/api/live', { headers: { ...auth(), upgrade: 'websocket' } }, { WRITES_FROZEN: '1' }))
    expect(res?.status).toBe(101)
    res?.webSocket?.accept()
    res?.webSocket?.close()
  })
  it('つないでから 1 時間ちょうどまでは知らせを送り、過ぎた画面は閉じる(画面はつなぎ直して読み直す = live.ts。入口が確かめ直す)', async () => {
    const T0 = Date.parse('2026-12-10T00:00:00Z')
    const iso = (ms: number) => new Date(T0 + ms).toISOString()
    const live = await atTime(iso(0), async () => {
      const res = await request('/api/live', { headers: { ...auth(), upgrade: 'websocket' } })
      const ws = res.webSocket
      assert(ws)
      ws.accept()
      return ws
    })
    const got: string[] = []
    live.addEventListener('message', (e) => got.push(String(e.data)))
    const closed = new Promise<number>((r) => live.addEventListener('close', (e) => r(e.code)))
    await atTime(iso(LIVE_MAX_MS - 1), () => add())
    await vi.waitFor(() => expect(got).toEqual(['todos']))
    await atTime(iso(LIVE_MAX_MS), () => add())
    await vi.waitFor(() => expect(got).toEqual(['todos', 'todos']))
    await atTime(iso(LIVE_MAX_MS + 1), () => add())
    expect(await closed).toBe(4001)
    expect(got).toEqual(['todos', 'todos']) // 過ぎた画面には送らずに閉じる(読み直しは画面がつなぎ直して行う)
  })
  it('画面から文字を送ると閉じる(知らせは片道)', async () => {
    const res = await request('/api/live', { headers: { ...auth(), upgrade: 'websocket' } })
    const ws = res.webSocket
    assert(ws)
    ws.accept()
    const closed = new Promise<number>((r) => ws.addEventListener('close', (e) => r(e.code)))
    ws.send('hello')
    expect(await closed).toBe(1003)
  })
  it('WebSocket に切り替えない GET は 426・ログインしていなければ 401', async () => {
    expect((await request('/api/live', { headers: auth() })).status).toBe(426)
    expect((await request('/api/live', { headers: { upgrade: 'websocket' } })).status).toBe(401)
  })
})
