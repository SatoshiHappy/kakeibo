// 世帯ごとの D1(基盤 §3.3)と、入口の判定(基盤 §3.1)の世帯の引きの行(3・4・5・7 行)。
// 世帯の引きは認可の条件なので、家族の世帯・母の世帯・両方・どちらにも無いを展開して通す
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import wranglerConfig from '../wrangler.jsonc?raw'
import { HOUSEHOLDS, householdForCron, households } from '../worker/households'
import type { Bindings } from '../worker/types'
import { accessToken, request, serveTestCerts } from './helpers'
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
      paymentMethod: 'cash',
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

/** 引くと誤りで終わる D1(世帯の D1 が答えない・壊れた) */
const brokenDb = {
  prepare: () => ({ bind: () => ({}) }),
  batch: () => Promise.reject(new Error('d1_down')),
} as unknown as D1Database

describe('§3.1 の 7 行: 全部の世帯が答え、ちょうど 1 つで見つかった → その世帯の D1・その利用者として通す', () => {
  it('家族の世帯の人は家族の利用者として扱う', async () => {
    const res = await me(FAMILY)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: FAMILY, displayName: 'アリス' })
  })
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
    expect(log).toHaveBeenCalledWith('household_lookup_failed', 'Error')
  })
  it('家族の世帯の D1 が誤りなら、どこにも無いメールも 403 でなく 500(引きの失敗が先)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await me('stranger@example.com', { DB: brokenDb })
    expect(res.status).toBe(500)
  })
})

describe('世帯の一覧(基盤 §3.3)', () => {
  it('毎日の判定の時刻は世帯ごとに 1 つで、wrangler.jsonc の triggers.crons と同じ(D1 の呼び出しの上限を世帯ごとにする)', () => {
    const crons = Object.values(HOUSEHOLDS).map((h) => h.cron)
    expect(new Set(crons).size).toBe(crons.length)
    const declared = JSON.parse(wranglerConfig.replace(/^\s*\/\/.*$/gm, '')).triggers.crons as string[]
    expect([...declared].sort()).toEqual([...crons].sort())
  })
  it('毎日の判定の時刻から、その世帯の D1 を選ぶ。一覧に無い時刻は選ばない', () => {
    const e = env as unknown as Bindings
    const [family, mother] = households(e)
    expect(householdForCron(e, '0 0 * * *')).toEqual(family)
    expect(householdForCron(e, '5 0 * * *')).toEqual(mother)
    expect(householdForCron(e, '0 1 * * *')).toBeUndefined()
  })
})
