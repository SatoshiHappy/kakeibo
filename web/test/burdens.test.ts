// 商品の負担(データと照合 表 BD)を口で確かめる: 入れる・読む・断る・集計の区分
import { beforeEach, describe, expect, it } from 'vitest'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables } from './db'
import { jstDate } from '../shared/dates'

let token: string
let seq = 0
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const get = async (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })
const today = jstDate()
const month = today.slice(0, 7)
type Item = { name: string; itemCategoryId: number; burden?: string; burdenUserId?: number | null; taxRate: null; baseAmount: number }
const body = (items: Item[]) => ({ clientRequestId: `bd-${++seq}`, receiptId: null, occurredOn: today, storeName: '店', paymentMethod: 'rakuten_card', items, adjustments: [] })
const me = async () => (await (await get('/api/me')).json<{ id: number }>()).id
type Detail = { updatedAt: string; items: { burden: string; burdenUserId: number | null }[] }
const detail = async (id: number) => (await get(`/api/expenses/${id}`)).json<Detail>()

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  await clearTables('entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'budgets')
})

describe('表 BD 商品の負担', () => {
  it('BD1・BD2・BD4: 負担と人を保存して読み直せる。負担を省けば家計費(古い呼び手・MCP)', async () => {
    const a = await me()
    const res = await request(
      '/api/expenses',
      json('POST', body([
        { name: '米', itemCategoryId: 1, taxRate: null, baseAmount: 1000 },
        { name: '鍋', itemCategoryId: 14, burden: 'extra', burdenUserId: null, taxRate: null, baseAmount: 3000 },
        { name: '化粧品', itemCategoryId: 3, burden: 'personal', burdenUserId: a, taxRate: null, baseAmount: 700 },
      ])),
    )
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    expect((await detail(id)).items.map((i) => [i.burden, i.burdenUserId])).toEqual([
      ['household', null],
      ['extra', null],
      ['personal', a],
    ])
  })
  it('BD1・BD2: 集計は商品カテゴリと区分の組の行。家計費は商品カテゴリの種類の行(予算つき)、特別費は区分 extra の行(予算は null)', async () => {
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: month, amount: 10000 }))
    await request('/api/expenses', json('POST', body([
      { name: '米', itemCategoryId: 1, taxRate: null, baseAmount: 1000 },
      { name: '祝いの寿司', itemCategoryId: 1, burden: 'extra', burdenUserId: null, taxRate: null, baseAmount: 5000 },
    ])))
    type S = { itemCategories: { itemCategoryId: number; kind: string; amount: number; budget: number | null }[] }
    const rows = (await (await get(`/api/summary?month=${month}`)).json<S>()).itemCategories.filter((c) => c.itemCategoryId === 1)
    expect(rows.map((r) => [r.kind, r.amount, r.budget])).toEqual([
      ['variable', 1000, 10000],
      ['extra', 5000, null],
    ])
  })
  it('人と負担の組が表 BD に無い・世帯に居ない人は 400 invalid_burden(作る・直す)', async () => {
    const a = await me()
    const bad: Item[] = [
      { name: 'x', itemCategoryId: 1, burden: 'personal', burdenUserId: null, taxRate: null, baseAmount: 1 }, // BD6
      { name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: a, taxRate: null, baseAmount: 1 }, // BD5
      { name: 'x', itemCategoryId: 1, burden: 'personal', burdenUserId: 999999, taxRate: null, baseAmount: 1 }, // 世帯に居ない人
    ]
    for (const it of bad) {
      const res = await request('/api/expenses', json('POST', body([it])))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_burden' })
    }
    // BD7: 一覧に無い負担は形の誤り
    expect((await request('/api/expenses', json('POST', body([{ name: 'x', itemCategoryId: 1, burden: 'wedding', burdenUserId: null, taxRate: null, baseAmount: 1 }])))).status).toBe(400)
    const { id } = await (await request('/api/expenses', json('POST', body([{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 1 }])))).json<{ id: number }>()
    const base = await detail(id)
    const put = await request(`/api/expenses/${id}`, json('PUT', { ...body([bad[0]!]), baseUpdatedAt: base.updatedAt, clientRequestId: undefined, receiptId: undefined, fromAssetId: null }))
    expect(put.status).toBe(400)
    expect(await put.json()).toEqual({ error: 'invalid_burden' })
    // 直す(全部を置き換える)ときは負担を省けない: 省いた呼び手が特別費・自費を黙って家計費に戻さない
    const { burden: _b, burdenUserId: _u, ...noBurden } = { ...bad[1]!, burden: 'household', burdenUserId: null }
    const omitted = await request(`/api/expenses/${id}`, json('PUT', { ...body([noBurden as Item]), baseUpdatedAt: base.updatedAt, clientRequestId: undefined, receiptId: undefined, fromAssetId: null }))
    expect(omitted.status).toBe(400)
    expect(await omitted.json()).toEqual({ error: 'invalid_body' })
  })
  it('BD4: 商品カテゴリだけ直す口(PATCH)は負担も直せる。負担を省けば今の負担のまま。表 BD に無い組は 400 invalid_burden', async () => {
    const a = await me()
    const { id } = await (await request('/api/expenses', json('POST', body([{ name: '化粧品', itemCategoryId: 1, taxRate: null, baseAmount: 700 }])))).json<{ id: number }>()
    const patch = async (b: object) => request(`/api/expenses/${id}/items/1`, json('PATCH', { baseUpdatedAt: (await detail(id)).updatedAt, ...b }))
    expect((await patch({ itemCategoryId: 3, burden: 'personal', burdenUserId: a })).status).toBe(200)
    expect((await detail(id)).items.map((i) => [i.burden, i.burdenUserId])).toEqual([['personal', a]])
    // 負担を省くと商品カテゴリだけ変わる(前の呼び手・MCP)
    expect((await patch({ itemCategoryId: 1 })).status).toBe(200)
    expect((await detail(id)).items.map((i) => [i.burden, i.burdenUserId])).toEqual([['personal', a]])
    const bad = await patch({ itemCategoryId: 1, burden: 'personal', burdenUserId: null }) // BD6
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'invalid_burden' })
  })
  it('自費の人の選択肢: 確かめて保存の口と支払元の一覧の口(MCP の list_payment_methods)が家族の id と名前を返す', async () => {
    const a = await me()
    const form = await (await get('/api/expense-form')).json<{ people: { userId: number; name: string }[] }>()
    expect(form.people).toContainEqual({ userId: a, name: 'アリス' })
    const methods = await (await get('/api/payment-methods')).json<{ people: { userId: number; name: string }[] }>()
    expect(methods.people).toEqual(form.people)
  })
})
