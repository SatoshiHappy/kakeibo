// 表 KV 口の版の照合(基盤 §3.2)。画面が送った契約の版が口と違えば 409 contract_mismatch、画面の印があって版が無ければ 401(書き込みの停止・入力の検査より先)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, SCREEN_MARK, SCREEN_MARK_HEADER } from '../shared/contract-version'
import type { Bindings } from '../worker/types'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables, countRows, unretireItemCategories } from './db'

let token: string
const OLD = `${CONTRACT_VERSION}-old`
/** 画面の印(src/lib/api.ts が全部の呼び出しに付ける。版を送る前の画面も付けていた) */
const XHR = { [SCREEN_MARK_HEADER]: SCREEN_MARK }
const expense = (key: string, version: string | null, body: Record<string, unknown> = {}) => ({
  method: 'POST',
  headers: {
    'cf-access-jwt-assertion': token,
    'content-type': 'application/json',
    ...(version === null ? {} : { [CONTRACT_VERSION_HEADER]: version }),
  },
  body: JSON.stringify({ clientRequestId: key, receiptId: null, occurredOn: '2026-11-01', storeName: '店', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: null, itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }], adjustments: [], ...body }),
})

afterEach(() => vi.restoreAllMocks())

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries')
  await unretireItemCategories()
})

describe('表 KV 口の版の照合', () => {
  it('KV の 1 行: 認証が通らなければ、版が違っても認証の結果。版は見ない(401・利用者の表に無い 403・CSRF の 403・公開鍵を取れない 500)', async () => {
    expect((await request('/api/me', { headers: { [CONTRACT_VERSION_HEADER]: OLD } })).status).toBe(401)
    // 画面の印があって版の無い呼び出し(3 行の条件)でも、認証が通らなければ認証の結果(利用者の表に無い人は 403 のまま)
    const unauth = await request('/api/me', { headers: XHR })
    expect(unauth.status).toBe(401)
    expect(await unauth.json()).not.toEqual({ error: 'contract_mismatch' })
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': await accessToken({ email: 'stranger@example.com' }), ...XHR } })).status).toBe(403)
    const stranger = await request('/api/me', { headers: { 'cf-access-jwt-assertion': await accessToken({ email: 'stranger@example.com' }), [CONTRACT_VERSION_HEADER]: OLD } })
    expect(stranger.status).toBe(403)
    expect(await stranger.json()).toEqual({ error: 'forbidden' })
    const csrf = await request('/api/me', {
      method: 'POST',
      headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example.com', 'sec-fetch-site': 'cross-site', [CONTRACT_VERSION_HEADER]: OLD },
      body: 'a=1',
    })
    expect(csrf.status).toBe(403)
    // 公開鍵を取れない(鍵の控えはチームのドメインごとなので、控えの無いドメインで確かめる)
    const down = 'https://down-kv.cloudflareaccess.example'
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      return url === `${down}/cdn-cgi/access/certs` ? new Response('down', { status: 503 }) : realFetch(input, init)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = await request('/api/me', { headers: { 'cf-access-jwt-assertion': await accessToken({ iss: down }), [CONTRACT_VERSION_HEADER]: OLD } }, { ACCESS_TEAM_DOMAIN: down as Bindings['ACCESS_TEAM_DOMAIN'] })
    expect(broken.status).toBe(500)
  })
  it('KV の 2 行: 版の見出しも画面の印も無い呼び出しは通す(画像の読み込み・外の AI の口)', async () => {
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token } })).status).toBe(200)
    expect((await request('/api/expenses', expense('kv2', null))).status).toBe(201)
  })
  it('KV の 3 行: 画面の印があって版の見出しが無い呼び出し(版を送る前の画面)は、読む口も書く口も 401 で断り、何も書かない', async () => {
    const read = await request('/api/home?month=2026-11', { headers: { 'cf-access-jwt-assertion': token, ...XHR } })
    expect(read.status).toBe(401)
    expect(await read.json()).toEqual({ error: 'contract_mismatch' })
    const write = expense('kv3', null)
    expect((await request('/api/expenses', { ...write, headers: { ...write.headers, ...XHR } })).status).toBe(401)
    // 凍結の間は Worker が版より先に 503 で断る(表 HD の優先順。凍結の間だけの代償。古い画面は次の読みで読み込み直す)
    expect((await request('/api/expenses', { ...write, headers: { ...write.headers, ...XHR } }, { WRITES_FROZEN: '1' })).status).toBe(503)
    expect(await countRows('entries')).toBe(0)
  })
  it('KV の 4 行: 口と同じ版は通す(画面の印があっても無くても)', async () => {
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION } })).status).toBe(200)
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, ...XHR } })).status).toBe(200)
    expect((await request('/api/expenses', expense('kv4', CONTRACT_VERSION))).status).toBe(201)
  })
  it('KV の 5 行: 口と違う版は、読む口も書く口も 409 contract_mismatch で断り、何も書かない(画面の印があっても無くても)', async () => {
    const read = await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: OLD } })
    expect(read.status).toBe(409)
    expect(await read.json()).toEqual({ error: 'contract_mismatch' })
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: OLD, ...XHR } })).status).toBe(409)
    expect((await request('/api/expenses', expense('kv5', OLD))).status).toBe(409)
    expect(await countRows('entries')).toBe(0)
  })
  it('KV の 5 行: 入力の検査(400)より先に断る(古い名前の体が入力の誤りで落ちる前に読み込み直させる)。凍結の間は Worker が先に 503(表 HD の優先順)', async () => {
    expect((await request('/api/expenses', expense('kv5-bad', OLD, { occurredOn: 'not-a-date' }))).status).toBe(409)
    expect((await request('/api/expenses', expense('kv5-bad', CONTRACT_VERSION, { occurredOn: 'not-a-date' }))).status).toBe(400)
    expect((await request('/api/expenses', expense('kv5-frozen', OLD), { WRITES_FROZEN: '1' })).status).toBe(503)
    // 読む口は凍結の間も DO に届き、版の違いは 409(読み込み直す)
    expect((await request('/api/me', { headers: { 'cf-access-jwt-assertion': token, [CONTRACT_VERSION_HEADER]: OLD } }, { WRITES_FROZEN: '1' })).status).toBe(409)
  })
})
