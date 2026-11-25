// 段 7: 入力の schema は知らない鍵を断る(基盤 §8.3 の段 7。段 7 の前の名前の体が黙って落ちて保存されないように)
import { beforeEach, describe, expect, it } from 'vitest'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables, countRows, unretireItemCategories } from './db'

let token: string
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const item = { name: null, itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }
const expense = (over: Record<string, unknown> = {}) => ({ clientRequestId: `strict-${crypto.randomUUID()}`, receiptId: null, occurredOn: '2026-11-01', storeName: '店', paymentMethod: 'household_other', fromAssetId: null, items: [item], adjustments: [], ...over })

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries')
  await unretireItemCategories()
})

describe('知らない鍵を断る', () => {
  it('段 7 の前の名前(spentOn)や知らない鍵の体は 400 で、何も書かない。今の名前だけなら通る', async () => {
    expect((await request('/api/expenses', json('POST', { ...expense(), spentOn: '2026-11-01' }))).status).toBe(400)
    expect((await request('/api/expenses', json('POST', expense({ items: [{ ...item, categoryId: 3 }] })))).status).toBe(400) // 商品の中も
    expect(await countRows('entries')).toBe(0)
    expect((await request('/api/expenses', json('POST', expense()))).status).toBe(201)
  })
  it('予算・確かめる一覧の口も、今の名前の体に足した前の名前の鍵(categoryId・chargeId)を断る', async () => {
    // 今の名前の体に前の名前の鍵を 1 つ足しただけでも断る(足さなければ通る体)
    expect((await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-11', amount: 100, categoryId: 1 }))).status).toBe(400)
    expect((await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-11', amount: 100 }))).status).toBe(200)
    expect((await request('/api/review/link', json('POST', { statementRowId: 1, expenseId: 1, chargeId: 1 }))).status).toBe(400)
    expect((await request('/api/review/link', json('POST', { statementRowId: 1, expenseId: 1 }))).status).toBe(404) // 鍵が通れば相手が無いの 404
  })
})
