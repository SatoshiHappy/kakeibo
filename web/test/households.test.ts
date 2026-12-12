// 世帯ごとの DO(基盤 §9.3)と、入口の判定(表 HD)の世帯をまたぐ行(HD3〜HD8)。
// 世帯の選びは認可の条件なので、家族の世帯・母の世帯・どちらにも無い・対応と users のずれを展開して通す
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../worker/index'
import { HOUSEHOLD_KEYS } from '../worker/domain/store'
import { OPS_CRON } from '../worker/ops-cron'
import { HOUSEHOLDS, householdForTime } from '../worker/households'
import { WRITES_FROZEN_HEADER } from '../shared/contract-version'
import { STORE_USER_HEADER } from '../worker/http/via'
import type { Bindings } from '../worker/types'
import { accessToken, atTime, ORIGIN, request, serveTestCerts } from './helpers'
import { addMotherUser, addUser, clearMotherHousehold, clearTables } from './db'

const FAMILY = 'alice@example.com'
const MOTHER = 'mother@example.com'
let seq = 0

beforeEach(async () => {
  serveTestCerts()
  await clearTables('entries', 'receipts')
  await clearMotherHousehold()
  await addUser(FAMILY, 'アリス')
  await addMotherUser(MOTHER, '母')
})
afterEach(() => vi.restoreAllMocks())

const as = async (email: string) => ({ 'cf-access-jwt-assertion': await accessToken({ email }), 'content-type': 'application/json' })

async function me(email: string, vars: Partial<Bindings> = {}) {
  return request('/api/me', { headers: await as(email) }, vars)
}

async function addExpense(email: string, storeName: string) {
  const res = await request('/api/expenses', {
    method: 'POST',
    headers: await as(email),
    body: JSON.stringify({
      clientRequestId: `h-${++seq}`,
      receiptId: null,
      occurredOn: '2026-11-03',
      storeName,
      paymentMethod: 'household_other', fromAssetId: null,
      items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100 }],
      adjustments: [],
    }),
  })
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}

async function storeNames(email: string) {
  const res = await request('/api/expenses?month=2026-11', { headers: await as(email) })
  expect(res.status).toBe(200)
  const ids = (await res.json<{ expenses: { id: number }[] }>()).expenses.map((e) => e.id)
  return Promise.all(
    ids.map(async (id) => (await (await request(`/api/expenses/${id}`, { headers: await as(email) })).json<{ storeName: string }>()).storeName),
  )
}


describe('HD9 世帯の対応と、その世帯の DO の利用者の表にある → その世帯の DO・その利用者として通す', () => {
  it('家族の世帯の人は家族の利用者として扱う', async () => {
    const res = await me(FAMILY)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: FAMILY, displayName: 'アリス' })
  })
  for (const email of [FAMILY, MOTHER]) {
    it(`読むだけの要求は HEAD も通す(HEAD は GET の口で答える。${email === FAMILY ? '家族' : '母'}の世帯)`, async () => {
      const res = await request('/api/me', { method: 'HEAD', headers: await as(email) })
      expect(res.status).toBe(200)
    })
  }
  it('画面が付けた見出し x-kakeibo-user は効かない(Worker が JWT のメールで必ず上書きする = 同じ世帯の別の人になりすませない。基盤 §9.1)', async () => {
    await addUser('bob@example.com', 'ボブ')
    const res = await request('/api/me', { headers: { ...(await as(FAMILY)), [STORE_USER_HEADER]: 'bob@example.com' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: FAMILY, displayName: 'アリス' })
  })
  it('母の世帯の人は母の世帯の利用者として扱う', async () => {
    const res = await me(MOTHER)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: MOTHER, displayName: '母' })
  })
  it('世帯の間で支出は見えない(書いた世帯の DO にだけ入る)', async () => {
    await addExpense(FAMILY, '家族の店')
    await addExpense(MOTHER, '母の店')
    expect(await storeNames(FAMILY)).toEqual(['家族の店'])
    expect(await storeNames(MOTHER)).toEqual(['母の店'])
  })
  it('ほかの世帯の支出の id を指しても届かない(同じ id は自分の世帯の行を指す)', async () => {
    const familyId = await addExpense(FAMILY, '家族の店')
    const res = await request(`/api/expenses/${familyId}`, { headers: await as(MOTHER) })
    expect(res.status).toBe(404)
  })
})

describe('レシートの画像(R2 は全部の世帯で 1 つのバケット。基盤 §3.3。M-6)', () => {
  const jpeg = (mark: number) => new Uint8Array([0xff, 0xd8, mark, 0xff, 0xd9])
  async function upload(email: string, mark: number) {
    const form = new FormData()
    form.set('clientRequestId', `img-${++seq}`)
    form.append('images', new File([jpeg(mark)], 'r.jpg', { type: 'image/jpeg' }))
    const res = await request('/api/receipts', { method: 'POST', headers: { 'cf-access-jwt-assertion': await accessToken({ email }) }, body: form })
    expect(res.status).toBe(201)
    return (await res.json<{ id: number }>()).id
  }
  const image = async (email: string, id: number) => request(`/api/receipts/${id}/images/1`, { headers: await as(email) })

  it('ほかの世帯のレシートの id を指しても、その画像と下書きに届かない(404)', async () => {
    const familyId = await upload(FAMILY, 1)
    expect((await image(MOTHER, familyId)).status).toBe(404)
    expect((await request(`/api/receipts/${familyId}`, { headers: await as(MOTHER) })).status).toBe(404)
    const own = await image(FAMILY, familyId)
    expect(own.status).toBe(200)
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(jpeg(1))
  })

  it('両方の世帯に同じ id のレシートがあっても、それぞれ自分の世帯の写真だけを返す', async () => {
    // 世帯ごとに id の続きが違うので、同じ id になるまで足す(どちらの D1 も AUTOINCREMENT。片方だけ進める)
    let familyId = await upload(FAMILY, 1)
    let motherId = await upload(MOTHER, 2)
    while (familyId !== motherId) {
      if (familyId < motherId) familyId = await upload(FAMILY, 1)
      else motherId = await upload(MOTHER, 2)
    }
    expect(new Uint8Array(await (await image(FAMILY, familyId)).arrayBuffer())).toEqual(jpeg(1))
    expect(new Uint8Array(await (await image(MOTHER, motherId)).arrayBuffer())).toEqual(jpeg(2))
  })
})

describe('HD3 世帯の対応(秘密の値)を読めない → 500(体は internal。記録を残す)', () => {
  for (const [why, map] of [
    ['無い', undefined],
    ['JSON でない', 'not json'],
    ['値が世帯の一覧に無い', JSON.stringify({ [FAMILY]: 'other' })],
    ['キーのメールが小文字でない', JSON.stringify({ 'Alice@example.com': 'family' })],
  ] as const) {
    it(why, async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const res = await me(FAMILY, { HOUSEHOLD_MAP: map })
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'internal' })
      expect(log).toHaveBeenCalledWith('household_map_invalid')
    })
  }
})

describe('HD4 世帯の対応に無いメール → 403(DO を呼ばない)', () => {
  it('どの世帯の対応にも無いメール(呼ぶと投げる DO を渡しても 403 = 呼んでいない)', async () => {
    const down = { getByName: () => ({ fetch: () => Promise.reject(new Error('must_not_call')) }) } as unknown as Bindings['HOUSEHOLD']
    const res = await me('stranger@example.com', { HOUSEHOLD: down })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })
})

describe('HD5 凍結中の状態を変える要求 → 503 writes_frozen(DO を呼ばない。見出し付き)・読むだけの要求は DO に渡す', () => {
  it('凍結中の POST は 503、GET は通る(どちらも見出し X-Writes-Frozen)', async () => {
    const write = await request('/api/expenses', { method: 'POST', headers: await as(FAMILY), body: '{}' }, { WRITES_FROZEN: '1' })
    expect(write.status).toBe(503)
    expect(await write.json()).toEqual({ error: 'writes_frozen' })
    expect(write.headers.get(WRITES_FROZEN_HEADER)).toBe('1')
    const read = await me(FAMILY, { WRITES_FROZEN: '1' })
    expect(read.status).toBe(200)
    expect(read.headers.get(WRITES_FROZEN_HEADER)).toBe('1')
  })
})

describe('HD6 世帯の DO に届かない・止まった → 500(体は internal。記録を残す)', () => {
  it('stub の呼び出しが投げる', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = { getByName: () => ({ fetch: () => Promise.reject(new Error('do_down')) }) } as unknown as Bindings['HOUSEHOLD']
    const res = await me(FAMILY, { HOUSEHOLD: down })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal' })
    expect(log).toHaveBeenCalledWith('household_do_failed', 'family', 'Error')
  })
})

describe('HD7 世帯の対応にあるが、その世帯の DO の利用者の表に無い(対応と users がずれた)→ 403', () => {
  it('対応は母の世帯を指すが、母の DO に居ない', async () => {
    const res = await me(FAMILY, { HOUSEHOLD_MAP: JSON.stringify({ [FAMILY]: 'mother' }) })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })
})

describe('HD8 その世帯の DO の利用者の表にあるが、状態を変える要求で CSRF の検査に外れる → 403(どちらの世帯でも)', () => {
  for (const email of [FAMILY, MOTHER]) {
    it(`${email === FAMILY ? '家族' : '母'}の世帯の人の、よそのオリジンからのフォームの POST`, async () => {
      const res = await request('/api/expenses', {
        method: 'POST',
        headers: { 'cf-access-jwt-assertion': await accessToken({ email }), 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example.com' },
        body: 'a=1',
      })
      // HD8 の 403(Hono の csrf の断り)。HD4・HD7 の 403(`{ error: 'forbidden' }`)と分ける
      expect(res.status).toBe(403)
      expect(await res.text()).toBe('Forbidden')
    })
    it(`${email === FAMILY ? '家族' : '母'}の世帯の人の、同じオリジンからのフォームの POST は入口を通る(HD9。体の誤りで 400)`, async () => {
      const res = await request('/api/expenses', {
        method: 'POST',
        headers: { 'cf-access-jwt-assertion': await accessToken({ email }), 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
        body: 'a=1',
      })
      expect(res.status).toBe(400)
    })
  }
})

describe('世帯の一覧(基盤 §9.3・表 DJ)', () => {
  it('Cron は運用の操作の 1 つだけ(wrangler.jsonc の triggers.crons。Workers Free の Cron はアカウントで 5 つまで)', () => {
    expect((env as unknown as { TEST_CRONS: string[] }).TEST_CRONS).toEqual([OPS_CRON])
  })
  it('毎日の判定の時刻は世帯ごとに別で、どれも運用の操作の Cron が回る分(回らない時刻だと、その世帯の判定が来ない)', () => {
    const times = Object.values(HOUSEHOLDS).map((h) => h.dailyAtUtc)
    expect(new Set(times).size).toBe(times.length)
    const [minutes = '', hours] = OPS_CRON.split(' ')
    expect(hours).toBe('*')
    for (const t of times) {
      expect(t).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/)
      expect(minutes.split(',').map(Number)).toContain(Number(t.slice(3)))
    }
  })
  it('世帯の一覧のキーは DO の世帯のキー(worker/domain/store.ts)と同じ(片方だけに足すと、その世帯の DO が起きない)', () => {
    expect([...HOUSEHOLD_KEYS].sort()).toEqual(Object.keys(HOUSEHOLDS).sort())
  })
  it('回の予定の時刻(UTC の時:分。秒は見ない)から、その世帯のキーを選ぶ。毎日の判定の時刻でない回は選ばない', () => {
    expect(householdForTime(Date.parse('2026-11-20T00:03:00Z'))).toBe('family')
    expect(householdForTime(Date.parse('2026-11-20T00:03:59.999Z'))).toBe('family')
    expect(householdForTime(Date.parse('2026-11-20T00:02:59.999Z'))).toBeUndefined()
    expect(householdForTime(Date.parse('2026-11-20T00:04:00Z'))).toBeUndefined()
    expect(householdForTime(Date.parse('2026-11-21T00:13:00Z'))).toBe('mother')
    expect(householdForTime(Date.parse('2026-11-20T00:23:00Z'))).toBeUndefined()
    expect(householdForTime(Date.parse('2026-11-20T12:03:00Z'))).toBeUndefined()
  })
})

describe('世帯の外の入口も、その世帯の DO だけを使う(表 DJ・基盤 §9.3)', () => {
  const recurring = { name: '家賃', itemCategoryId: 4, amount: 50000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 20 }
  const register = (email: string) =>
    atTime('2026-11-20T00:00:00Z', async () =>
      request('/api/recurring', { method: 'POST', headers: await as(email), body: JSON.stringify({ clientRequestId: `hr-${++seq}`, ...recurring }) }),
    )
  const countIn = async (email: string) =>
    (await (await request('/api/expenses?month=2026-11', { headers: await as(email) })).json<{ expenses: unknown[] }>()).expenses.length

  const fire = async (cron: string, at: string) => {
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron, scheduledTime: Date.parse(at), noRetry: () => {} } as ScheduledController, env as unknown as Bindings, ctx)
    await Promise.allSettled(waits)
    return waits.length
  }
  const registerBoth = async () => {
    await clearTables('recurring_entries')
    expect((await register(FAMILY)).status).toBe(201)
    expect((await register(MOTHER)).status).toBe(201)
  }

  it('母の世帯の時刻の回は、母の世帯の固定費入力だけを作る(家族の世帯の分は家族の時刻まで作らない)', async () => {
    await registerBoth()
    expect(await fire(OPS_CRON, '2026-11-20T00:13:00Z')).toBe(2) // 運用の操作と母の毎日の判定
    expect(await countIn(MOTHER)).toBe(1)
    expect(await countIn(FAMILY)).toBe(0)
  })

  it('家族の世帯の時刻の回は、家族の世帯の固定費入力だけを作る', async () => {
    await registerBoth()
    expect(await fire(OPS_CRON, '2026-11-20T00:03:00Z')).toBe(2)
    expect(await countIn(FAMILY)).toBe(1)
    expect(await countIn(MOTHER)).toBe(0)
  })

  it('毎日の判定の時刻でない回は、運用の操作だけを流し、どの世帯の判定も回さない', async () => {
    await registerBoth()
    expect(await fire(OPS_CRON, '2026-11-20T00:23:00Z')).toBe(1)
    expect(await countIn(FAMILY)).toBe(0)
    expect(await countIn(MOTHER)).toBe(0)
  })

  it('宣言に無い Cron の式の回は、何も回さない(記録だけ残す)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await fire('0 0 * * *', '2026-11-20T00:00:00Z')).toBe(0)
    expect(log).toHaveBeenCalledWith('scheduled_unknown_cron', '0 0 * * *')
  })

  it('外の AI の口(MCP)も、ログインした人の世帯の支出だけを読む', async () => {
    await addExpense(FAMILY, '家族の店')
    await addExpense(MOTHER, '母の店')
    const res = await request('/api/mcp', {
      method: 'POST',
      headers: { ...(await as(MOTHER)), accept: 'application/json, text/event-stream', origin: ORIGIN },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_expenses', arguments: { month: '2026-11' } } }),
    })
    expect(res.status).toBe(200)
    const text = (await res.json<{ result: { content: { text: string }[] } }>()).result.content[0]!.text
    expect(text).toContain('母の店')
    expect(text).not.toContain('家族の店')
  })
})
