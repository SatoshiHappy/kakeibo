// 家族の ToDo の口(要求.md「家族の ToDo」・見た目.md §6 表 TF の TF3)と完了の通知(表 TT・完了したら知らせる人)・開いている画面への知らせ
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_MAX_MS } from '../worker/household-store'
import { transactOk } from '../worker/db/run'
import { todoDoneNoticeTargets } from '../worker/db/reads/todos'
import type { Res } from '../shared/contracts'
import { accessToken, atTime as atClock, request, serveTestCerts } from './helpers'
import { addUser, clearTables, householdAlarm, runHouseholdAlarm, setHouseholdAlarm, todoRecipientCount } from './db'
import { withHouseholdDb, withStoreEnv } from './store-db'
import { pushClientKeys, TEST_VAPID } from './push'

let token: string
const auth = () => ({ 'cf-access-jwt-assertion': token })
const json = (method: string, body: unknown) => ({ method, headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
const base = { title: '牛乳を買う', category: 'shop', dueOn: null, priority: false, memo: null, notifyTo: [] as number[] }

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
  it('足した ToDo がホームに出る(知らせないなら notifyTo は空)・家族は自分の印と通知を受け取れるかを持つ', async () => {
    const id = await add({ title: '  保険の書類を出す ', category: 'paper', dueOn: '2026-12-15', priority: true, memo: null })
    expect(await shown(id)).toMatchObject({ title: '保険の書類を出す', category: 'paper', dueOn: '2026-12-15', priority: true, doneAt: null, notifyTo: [] })
    await subscribe('bob@example.com', 'https://push.example/bob')
    const members = (await home()).members
    expect(members.find((m) => m.id === me.id)).toMatchObject({ name: '妻', isMe: true, canNotify: false })
    expect(members.find((m) => m.id === me.bob)).toMatchObject({ name: '夫', isMe: false, canNotify: true })
  })
  it('入力を断る: 空のやること・101 字・知らないカテゴリ・ない日付・知らせる人が 21 人・前の形の通知(notify)', async () => {
    const many = Array.from({ length: 21 }, (_, i) => i + 1)
    for (const body of [{ title: '  ' }, { title: 'あ'.repeat(101) }, { category: 'fun' }, { dueOn: '2026-02-30' }, { notifyTo: many }, { notify: null }]) {
      expect((await request('/api/todos', json('POST', { ...base, ...body }))).status, JSON.stringify(body)).toBe(400)
    }
    expect((await request('/api/todos', json('POST', { ...base, title: 'あ'.repeat(100) }))).status).toBe(201)
  })
  it('家族でない知らせる人は unknown_member で断り、何も書かない', async () => {
    const res = await request('/api/todos', json('POST', { ...base, notifyTo: [me.bob, 99999] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'unknown_member' })
    expect((await home()).todos).toEqual([])
  })
  it('直すのは やること・カテゴリ・期限・優先・詳細だけ(完了したら知らせる人は変えない)。同じ人を 2 回渡しても 1 人', async () => {
    const id = await add({ notifyTo: [me.bob, me.bob] })
    const res = await request(`/api/todos/${id}`, json('PATCH', { title: '牛乳 2 本', category: 'chore', dueOn: '2026-12-10', priority: true, memo: null }))
    expect(res.status).toBe(200)
    expect(await shown(id)).toMatchObject({ title: '牛乳 2 本', category: 'chore', dueOn: '2026-12-10', priority: true, notifyTo: [me.bob] })
  })
  it('詳細: 前後の空白を外して残し、空にすると null(何も書かない)。1001 字は断る。省くと null', async () => {
    const id = await add({ memo: '  無印の 2 合用\n引き出しに入る大きさ ' })
    expect(await shown(id)).toMatchObject({ memo: '無印の 2 合用\n引き出しに入る大きさ' })
    expect((await request(`/api/todos/${id}`, json('PATCH', { title: '牛乳を買う', category: 'shop', dueOn: null, priority: false, memo: '   ' }))).status).toBe(200)
    expect(await shown(id)).toMatchObject({ memo: null })
    expect((await request('/api/todos', json('POST', { ...base, memo: 'あ'.repeat(1001) }))).status).toBe(400)
    // 省いた体(MCP・詳細の欄の前の版)は null として足す。知らせる人も省けば空
    const { memo: _, notifyTo: _n, ...noMemo } = base
    const res = await request('/api/todos', json('POST', noMemo))
    expect(res.status).toBe(201)
    const { id: plain } = await res.json<{ id: number }>()
    expect(await shown(plain)).toMatchObject({ memo: null, notifyTo: [] })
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
  it('消すと知らせる人も一緒に消え、ホームに出ない', async () => {
    const id = await add({ notifyTo: [me.id, me.bob] })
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

describe('表 TT 完了の通知', () => {
  /** as(メール)の人として完了にする・戻す。DO の環境に VAPID の鍵を重ねる(送るのは口の後の DO = household-store.ts) */
  async function setDone(id: number, done: boolean, as = 'bob@example.com') {
    const t = await accessToken({ email: as })
    const res = await withStoreEnv(TEST_VAPID, () =>
      request(`/api/todos/${id}/done`, { method: 'PUT', headers: { 'cf-access-jwt-assertion': t, 'content-type': 'application/json' }, body: JSON.stringify({ done }) }),
    )
    expect(res.status).toBe(200)
  }
  beforeEach(async () => {
    await subscribe('alice@example.com', 'https://push.example/alice')
    await subscribe('bob@example.com', 'https://push.example/bob')
  })

  it('TT1 知らせる人の無い ToDo は、完了にしても送らない', async () => {
    const id = await add()
    const urls = pushService()
    await setDone(id, true)
    expect(urls).toEqual([])
  })
  it('TT2 まだ → 完了: 知らせる人の購読へ、やることを本文に送る。完了にした本人には送らない', async () => {
    const id = await add({ title: '牛乳', notifyTo: [me.id, me.bob] })
    expect(await shown(id)).toMatchObject({ notifyTo: [me.id, me.bob] })
    expect(await withHouseholdDb((db) => transactOk(db, (t) => t.all(todoDoneNoticeTargets(id))))).toEqual([]) // まだのものは送る先が無い
    const urls = pushService()
    await setDone(id, true, 'bob@example.com')
    expect(urls).toEqual(['https://push.example/alice'])
    expect(await withHouseholdDb((db) => transactOk(db, (t) => t.all(todoDoneNoticeTargets(id))))).toEqual([expect.objectContaining({ title: '牛乳', endpoint: 'https://push.example/alice' })])
  })
  it('TT1 自分だけに知らせる ToDo を自分で完了にしたら送らない(知らせる人から本人を除く)', async () => {
    const id = await add({ notifyTo: [me.id] })
    const urls = pushService()
    await setDone(id, true, 'alice@example.com')
    expect(urls).toEqual([])
  })
  it('TT4 まだのものを戻しても何も変えず送らない。TT3 完了のものをもう一度完了にしても・戻しても送らない。TT2 戻してからもう一度完了にしたら、また送る', async () => {
    const id = await add({ notifyTo: [me.id] })
    const urls = pushService()
    await setDone(id, false)
    expect((await shown(id))?.doneAt).toBeNull()
    expect(urls).toEqual([])
    await setDone(id, true)
    await setDone(id, true)
    expect(urls).toHaveLength(1)
    await setDone(id, false)
    expect(urls).toHaveLength(1)
    await setDone(id, true)
    expect(urls).toEqual(['https://push.example/alice', 'https://push.example/alice'])
  })
  it('送れなくても(鍵が無い)完了は確定し、記録だけ残す(送り直さない)', async () => {
    const id = await add({ notifyTo: [me.id] })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bob = await accessToken({ email: 'bob@example.com' })
    const res = await request(`/api/todos/${id}/done`, { method: 'PUT', headers: { 'cf-access-jwt-assertion': bob, 'content-type': 'application/json' }, body: JSON.stringify({ done: true }) })
    expect(res.status).toBe(200)
    expect((await shown(id))?.doneAt).not.toBeNull()
    expect(errors).toHaveBeenCalledWith('todo_notice_failed', expect.any(String), 'vapid_not_configured')
  })
  it('前の版が掛けた Alarm(作成時の通知)が来ても何もせず、Alarm は残らない', async () => {
    await setHouseholdAlarm(Date.now() + 60_000)
    expect(await householdAlarm()).not.toBeNull()
    expect(await runHouseholdAlarm()).toBe(true)
    expect(await householdAlarm()).toBeNull()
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
