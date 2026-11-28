// 世帯ごとの D1(基盤 §3.3)と、入口の判定(基盤 §3.1)の世帯の引きの行(3・4・5・7 行)。
// 世帯の引きは認可の条件なので、家族の世帯・母の世帯・両方・どちらにも無いを展開して通す
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../worker/index'
import { HOUSEHOLD_KEYS } from '../worker/domain/store'
import { OPS_CRON } from '../worker/ops-cron'
import { HOUSEHOLDS, householdForCron, households, LOOKUP_WAIT_MS } from '../worker/households'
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

/** 引くと誤りで終わる D1(世帯の D1 が壊れた) */
const brokenDb = {
  prepare: () => ({ bind: () => ({}) }),
  batch: () => Promise.reject(new Error('d1_down')),
} as unknown as D1Database

/** 引いても答えない D1(世帯の D1 が止まった) */
const silentDb = {
  prepare: () => ({ bind: () => ({}) }),
  batch: () => new Promise(() => {}),
} as unknown as D1Database

describe('§3.1 の 7 行: 全部の世帯が答え、ちょうど 1 つで見つかった → その世帯の D1・その利用者として通す', () => {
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
  it('母の世帯の人は母の世帯の利用者として扱う', async () => {
    const res = await me(MOTHER)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: MOTHER, displayName: '母' })
  })
  it('世帯の間で支出は見えない(書いた世帯の D1 にだけ入る)', async () => {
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

describe('§3.1 の 4 行: 全部の世帯が答え、どこにも無い → 403', () => {
  it('どの世帯の利用者の表にも無いメール', async () => {
    const res = await me('stranger@example.com')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })
})

describe('§3.1 の 5 行: 2 つ以上の世帯で見つかった → 500(設定の誤り。どちらの世帯にも入れない)', () => {
  it('同じメールが家族と母の両方の世帯にある', async () => {
    await addMotherUser(FAMILY)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await me(FAMILY)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'household_conflict' })
    expect(log).toHaveBeenCalledWith('household_conflict', 'family,mother')
  })
})

describe('§3.1 の 3 行: どれかの世帯の D1 が答えない → 見つかった数によらず 500', () => {
  it('母の世帯の D1 が誤りなら、家族の世帯の人も 500(見つかった 1 つで通さない)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await me(FAMILY, { DB_MOTHER: brokenDb })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'household_lookup_failed' })
    expect(log).toHaveBeenCalledWith('household_lookup_failed', 'mother', 'Error')
  })
  it(`母の世帯の D1 が ${LOOKUP_WAIT_MS} ms までに答えなければ、家族の世帯の人も 500(待ち続けない)`, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const started = Date.now()
    const res = await me(FAMILY, { DB_MOTHER: silentDb })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'household_lookup_failed' })
    expect(Date.now() - started).toBeLessThan(LOOKUP_WAIT_MS + 2000)
    expect(log).toHaveBeenCalledWith('household_lookup_failed', 'mother', 'timeout')
  })
  it(`家族の世帯の D1 が ${LOOKUP_WAIT_MS} ms までに答えなければ、どこにも無いメールも 403 でなく 500`, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const started = Date.now()
    const res = await me('stranger@example.com', { DB: silentDb })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'household_lookup_failed' })
    expect(Date.now() - started).toBeLessThan(LOOKUP_WAIT_MS + 2000)
    expect(log).toHaveBeenCalledWith('household_lookup_failed', 'family', 'timeout')
  })
  it('家族の世帯の D1 が誤りなら、どこにも無いメールも 403 でなく 500(引きの失敗が先)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await me('stranger@example.com', { DB: brokenDb })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'household_lookup_failed' })
    expect(log).toHaveBeenCalledWith('household_lookup_failed', 'family', 'Error')
  })
})

describe('§3.1 の 6 行: ちょうど 1 つの世帯で見つかったが、状態を変える要求で CSRF の検査に外れる → 403(どちらの世帯でも)', () => {
  for (const email of [FAMILY, MOTHER]) {
    it(`${email === FAMILY ? '家族' : '母'}の世帯の人の、よそのオリジンからのフォームの POST`, async () => {
      const res = await request('/api/expenses', {
        method: 'POST',
        headers: { 'cf-access-jwt-assertion': await accessToken({ email }), 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example.com' },
        body: 'a=1',
      })
      // 6 行の 403(Hono の csrf の断り)。4 行の 403(`{ error: 'forbidden' }` = 世帯で見つからない)と分ける
      expect(res.status).toBe(403)
      expect(await res.text()).toBe('Forbidden')
    })
    it(`${email === FAMILY ? '家族' : '母'}の世帯の人の、同じオリジンからのフォームの POST は入口を通る(7 行。体の誤りで 400)`, async () => {
      const res = await request('/api/expenses', {
        method: 'POST',
        headers: { 'cf-access-jwt-assertion': await accessToken({ email }), 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN },
        body: 'a=1',
      })
      expect(res.status).toBe(400)
    })
  }
})

describe('世帯の一覧(基盤 §3.3)', () => {
  it('毎日の判定の時刻は世帯ごとに 1 つで、wrangler.jsonc の triggers.crons と同じ(D1 の呼び出しの上限を世帯ごとにする)', () => {
    const crons = Object.values(HOUSEHOLDS).map((h) => h.cron)
    expect(new Set(crons).size).toBe(crons.length)
    const declared = (env as unknown as { TEST_CRONS: string[] }).TEST_CRONS
    // ほかに運用の操作の Cron が 1 つ(基盤 §9.5)
    expect([...declared].sort()).toEqual([...crons, OPS_CRON].sort())
  })
  it('DO の世帯のキー(worker/domain/store.ts)は世帯の一覧の名前と同じ(片方だけに足すと、その世帯の DO が起きない)', () => {
    expect([...HOUSEHOLD_KEYS].sort()).toEqual(Object.values(HOUSEHOLDS).map((h) => h.name).sort())
  })
  it('lint の D1 の束縛の禁止(worker・run.ts・DO のクラス・テスト)は、どれも世帯の一覧の束縛を全部持つ', () => {
    const restrictions = (env as unknown as { TEST_LINT_RESTRICTIONS: { files: string[]; properties: string[] }[] }).TEST_LINT_RESTRICTIONS
    const bindings = Object.keys(HOUSEHOLDS).sort()
    const scopes = [['worker/**/*.ts'], ['worker/db/run.ts'], ['worker/household-store.ts'], ['worker/ops-cron.ts'], ['test/**/*.ts']]
    for (const files of scopes) {
      const r = restrictions.find((x) => JSON.stringify(x.files) === JSON.stringify(files))
      expect(r, files.join(',')).toBeDefined()
      expect(r!.properties.filter((p) => p.startsWith('DB')).sort(), files.join(',')).toEqual(bindings)
    }
  })
  it('毎日の判定の時刻から、その世帯の D1 を選ぶ。一覧に無い時刻は選ばない', () => {
    const e = env as unknown as Bindings
    const [family, mother] = households(e)
    expect(householdForCron(e, '0 0 * * *')).toEqual(family)
    expect(householdForCron(e, '5 0 * * *')).toEqual(mother)
    expect(householdForCron(e, '0 1 * * *')).toBeUndefined()
  })
})

describe('世帯の外の入口も、その世帯の D1 だけを使う(基盤 §3.3)', () => {
  const recurring = { name: '家賃', itemCategoryId: 4, amount: 50000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 20 }
  const register = (email: string) =>
    atTime('2026-11-20T00:00:00Z', async () =>
      request('/api/recurring', { method: 'POST', headers: await as(email), body: JSON.stringify({ clientRequestId: `hr-${++seq}`, ...recurring }) }),
    )
  const countIn = async (email: string) =>
    (await (await request('/api/expenses?month=2026-11', { headers: await as(email) })).json<{ expenses: unknown[] }>()).expenses.length

  it('母の世帯の時刻の毎日の判定は、母の世帯の繰り返し入力だけを作る(家族の世帯の分は家族の時刻まで作らない)', async () => {
    await clearTables('recurring_entries')
    expect((await register(FAMILY)).status).toBe(201)
    expect((await register(MOTHER)).status).toBe(201)
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron: '5 0 * * *', scheduledTime: Date.parse('2026-11-20T00:05:00Z'), noRetry: () => {} } as ScheduledController, env as unknown as Bindings, ctx)
    await Promise.all(waits)
    expect(await countIn(MOTHER)).toBe(1)
    expect(await countIn(FAMILY)).toBe(0)
  })

  it('一覧に無い時刻の毎日の判定は、どの世帯も回さない(記録だけ残す)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron: '0 1 * * *', scheduledTime: Date.parse('2026-11-20T01:00:00Z'), noRetry: () => {} } as ScheduledController, env as unknown as Bindings, ctx)
    expect(waits).toHaveLength(0)
    expect(log).toHaveBeenCalledWith('scheduled_unknown_cron', '0 1 * * *')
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
