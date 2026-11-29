// 本番の表を移す間の書き込みの停止(基盤 §9.7 の切り替え・規則 F)。WRITES_FROZEN = '1' の版は書く口を 503 で断り、毎日の判定もしない。
// 止めた版の応答には見出し X-Writes-Frozen を付ける(画面のメンテナンス = 表 K の K9・K10)
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../worker/index'
import type { Bindings } from '../worker/types'
import { WRITES_FROZEN_HEADER } from '../shared/contract-version'
import { accessToken, request, serveTestCerts, uploadReceipt } from './helpers'
import { addUser, clearTables, recurringExpenseCount, seedRecurring, unretireItemCategories } from './db'

let token: string
const frozen = { WRITES_FROZEN: '1' }
const expense = (key: string) => ({
  method: 'POST',
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify({ clientRequestId: key, receiptId: null, occurredOn: '2026-11-01', storeName: '店', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: null, itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }], adjustments: [] }),
})

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'recurring_entries')
  await unretireItemCategories()
})

describe('書き込みの停止', () => {
  it('止めた版は書く口を 503 writes_frozen で断り、何も書かない', async () => {
    const res = await request('/api/expenses', expense('frozen-1'), frozen)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'writes_frozen' })
    expect(res.headers.get(WRITES_FROZEN_HEADER)).toBe('1') // K10
    const list = await request('/api/expenses?month=2026-11', { headers: { 'cf-access-jwt-assertion': token } })
    expect((await list.json<{ expenses: unknown[] }>()).expenses).toEqual([])
  })
  it('止めた版も読む口は通し、応答に見出しを付ける(K9。体を流す画像の応答も)・ログインの無い要求は止める前に 401', async () => {
    const read = await request('/api/expenses?month=2026-11', { headers: { 'cf-access-jwt-assertion': token } }, frozen)
    expect(read.status).toBe(200)
    expect(read.headers.get(WRITES_FROZEN_HEADER)).toBe('1')
    const id = await uploadReceipt(token, 'frozen-img')
    const image = await request(`/api/receipts/${id}/images/1`, { headers: { 'cf-access-jwt-assertion': token } }, frozen)
    expect(image.status).toBe(200)
    expect(image.headers.get(WRITES_FROZEN_HEADER)).toBe('1')
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
    expect((await request('/api/expenses', { ...expense('frozen-2'), headers: { 'content-type': 'application/json' } }, frozen)).status).toBe(401)
  })
  it('止めていない版は書ける(WRITES_FROZEN が 1 でなければ止めない)', async () => {
    const res = await request('/api/expenses', expense('frozen-3'), { WRITES_FROZEN: '0' })
    expect(res.status).toBe(201)
    expect(res.headers.get(WRITES_FROZEN_HEADER)).toBeNull() // K1
  })
  it('止めた版は毎日の判定で繰り返し入力を作らない', async () => {
    const id = await seedRecurring({ day: 27, nextOn: '2026-10-27', key: 'frozen-r' })
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
    const controller = { scheduledTime: Date.parse('2026-10-27T00:00:00Z'), cron: '0 0 * * *', noRetry: () => {} } as ScheduledController
    await worker.scheduled(controller, { ...(env as unknown as Bindings), ...frozen }, ctx)
    await Promise.all(waits)
    expect(await recurringExpenseCount(id)).toBe(0)
    await worker.scheduled(controller, env as unknown as Bindings, ctx)
    await Promise.all(waits)
    expect(await recurringExpenseCount(id)).toBe(1)
  })
})
