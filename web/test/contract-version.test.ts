// 表 KV 口の版の照合(基盤 §3.2)。画面が送った契約の版が口と違えば 409 contract_mismatch(書き込みの停止・入力の検査より先)
import { beforeEach, describe, expect, it } from 'vitest'
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER } from '../shared/contract-version'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables, countRows, unretireCategories } from './db'

let token: string
const OLD = `${CONTRACT_VERSION}-old`
const expense = (key: string, version: string | null, body: Record<string, unknown> = {}) => ({
  method: 'POST',
  headers: {
    'cf-access-jwt-assertion': token,
    'content-type': 'application/json',
    ...(version === null ? {} : { [CONTRACT_VERSION_HEADER]: version }),
  },
  body: JSON.stringify({ clientRequestId: key, receiptId: null, spentOn: '2026-11-01', storeName: '店', paymentMethod: 'cash', items: [{ name: null, categoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }], adjustments: [], ...body }),
})

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries')
  await unretireCategories()
})

describe('表 KV 口の版の照合', () => {
  it('KV の 1 行: 認証が通らなければ、版が違っても認証の結果(401)。版は見ない', async () => {
    const res = await request('/api/me', { headers: { [CONTRACT_VERSION_HEADER]: OLD } })
    expect(res.status).toBe(401)
  })
  it('KV の 2 行: 版の見出しが無い呼び出しは通す(画像の読み込み・外の AI の口・この仕組みの前の画面)', async () => {
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token } })).status).toBe(200)
    expect((await request('/api/expenses', expense('kv2', null))).status).toBe(201)
  })
  it('KV の 3 行: 口と同じ版は通す', async () => {
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION } })).status).toBe(200)
    expect((await request('/api/expenses', expense('kv3', CONTRACT_VERSION))).status).toBe(201)
  })
  it('KV の 4 行: 口と違う版は、読む口も書く口も 409 contract_mismatch で断り、何も書かない', async () => {
    const read = await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: OLD } })
    expect(read.status).toBe(409)
    expect(await read.json()).toEqual({ error: 'contract_mismatch' })
    expect((await request('/api/expenses', expense('kv4', OLD))).status).toBe(409)
    expect(await countRows('entries')).toBe(0)
  })
  it('KV の 4 行: 入力の検査(400)と書き込みの停止(503)より先に断る(古い名前の体が入力の誤りで落ちる前に読み込み直させる)', async () => {
    expect((await request('/api/expenses', expense('kv4-bad', OLD, { spentOn: 'not-a-date' }))).status).toBe(409)
    expect((await request('/api/expenses', expense('kv4-bad', CONTRACT_VERSION, { spentOn: 'not-a-date' }))).status).toBe(400)
    expect((await request('/api/expenses', expense('kv4-frozen', OLD), { WRITES_FROZEN: '1' })).status).toBe(409)
  })
})
