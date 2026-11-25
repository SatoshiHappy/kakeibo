// 本番の表を移す間の書き込みの停止(基盤 §8.3 の段 6 の切り替え)。WRITES_FROZEN = '1' の版は書く口を 503 で断り、毎日の判定もしない
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../worker/index'
import type { Bindings } from '../worker/types'
import { accessToken, request, serveTestCerts } from './helpers'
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
    const list = await request('/api/expenses?month=2026-11', { headers: { 'cf-access-jwt-assertion': token } })
    expect((await list.json<{ expenses: unknown[] }>()).expenses).toEqual([])
  })
  it('止めた版も読む口は通す・ログインの無い要求は止める前に 401', async () => {
    expect((await request('/api/expenses?month=2026-11', { headers: { 'cf-access-jwt-assertion': token } }, frozen)).status).toBe(200)
    expect((await request('/api/expenses', { ...expense('frozen-2'), headers: { 'content-type': 'application/json' } }, frozen)).status).toBe(401)
  })
  it('止めていない版は書ける(WRITES_FROZEN が 1 でなければ止めない)', async () => {
    expect((await request('/api/expenses', expense('frozen-3'), { WRITES_FROZEN: '0' })).status).toBe(201)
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
