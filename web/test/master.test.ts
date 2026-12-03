// 商品カテゴリ・予算・集計の口
import { addMonths, jstDate } from '../shared/dates'
import { beforeEach, describe, expect, it } from 'vitest'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, budgetRowCount, clearTables } from './db'

let token: string
let seq = 0
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const get = (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'budgets')
})

async function expense(occurredOn: string, items: [number, number][]) {
  const res = await request(
    '/api/expenses',
    json('POST', {
      clientRequestId: `m-${++seq}`,
      receiptId: null,
      occurredOn,
      storeName: 's',
      paymentMethod: 'household_other', fromAssetId: null,
      items: items.map(([itemCategoryId, baseAmount]) => ({ name: 'x', itemCategoryId, taxRate: null, baseAmount })),
      adjustments: [],
    }),
  )
  expect(res.status).toBe(201)
}

describe('商品カテゴリ', () => {
  it('繰り越す(§1.3 の carries_over): 足すときも直すときも入れられ、予算の画面の応答に出る。送らなければ今のまま', async () => {
    const res = await request('/api/item-categories', json('POST', { name: '光熱の取り置き', kind: 'variable', carriesOver: true }))
    expect(res.status).toBe(201)
    const id = (await res.json<{ id: number }>()).id
    const carry = async () => (await (await get('/api/prefs?month=2026-11')).json<{ itemCategories: { id: number; carriesOver: boolean }[] }>()).itemCategories.find((c) => c.id === id)!.carriesOver
    expect(await carry()).toBe(true)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { name: '光熱' }))).status).toBe(200)
    expect(await carry()).toBe(true)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { carriesOver: false }))).status).toBe(200)
    expect(await carry()).toBe(false)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { carriesOver: 1 }))).status).toBe(400)
    // 送らなければ繰り越さない
    const plain = await (await request('/api/item-categories', json('POST', { name: '光熱2', kind: 'variable' }))).json<{ id: number }>()
    const prefs = await (await get('/api/prefs?month=2026-11')).json<{ itemCategories: { id: number; carriesOver: boolean }[] }>()
    expect(prefs.itemCategories.find((c) => c.id === plain.id)!.carriesOver).toBe(false)
  })
  it('足す・名前と種類を変える・やめる', async () => {
    const res = await request('/api/item-categories', json('POST', { name: 'ペット', kind: 'variable' }))
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { name: 'ペット用品', kind: 'extra', retired: true }))).status).toBe(200)
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; name: string; kind: string; retired: boolean }[] }>()
    expect(itemCategories.find((c) => c.id === id)).toMatchObject({ name: 'ペット用品', kind: 'extra', retired: true })
  })
  it('種類が無い・知らない種類は 400', async () => {
    expect((await request('/api/item-categories', json('POST', { name: '犬' }))).status).toBe(400)
    expect(await (await request('/api/item-categories', json('POST', { name: '犬', kind: 'monthly' }))).json()).toEqual({ error: 'invalid_kind' })
    expect(await (await request('/api/item-categories/1', json('PATCH', { kind: 'monthly' }))).json()).toEqual({ error: 'invalid_kind' })
    // 表 M の M5: 参照の表にあっても、選べない種類(結婚資金から)には足す・変えるとも 400
    expect(await (await request('/api/item-categories', json('POST', { name: '犬', kind: 'wedding' }))).json()).toEqual({ error: 'invalid_kind' })
    expect(await (await request('/api/item-categories/1', json('PATCH', { kind: 'wedding' }))).json()).toEqual({ error: 'invalid_kind' })
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; kind: string }[] }>()
    expect(itemCategories.find((c) => c.id === 1)!.kind).toBe('variable')
  })
  it('同じ名前は 409', async () => {
    expect((await request('/api/item-categories', json('POST', { name: '食費', kind: 'variable' }))).status).toBe(409)
  })
  it('未分類はやめられない(409)', async () => {
    expect((await request('/api/item-categories/19', json('PATCH', { retired: true }))).status).toBe(409)
  })
  it('結果の優先順: 体 400 → 種類 400 → 商品カテゴリが無い 404 → 未分類をやめる 409 → 名前が重なる 409(§1.3)', async () => {
    const err = async (path: string, method: string, body: unknown) => {
      const res = await request(path, json(method, body))
      return [res.status, (await res.json<{ error: string }>()).error]
    }
    expect(await err('/api/item-categories/999', 'PATCH', { sortOrder: 'a', kind: 'monthly' })).toEqual([400, 'invalid_body'])
    expect(await err('/api/item-categories', 'POST', { name: '食費', kind: 'monthly' })).toEqual([400, 'invalid_kind'])
    expect(await err('/api/item-categories/999', 'PATCH', { kind: 'monthly' })).toEqual([400, 'invalid_kind'])
    expect(await err('/api/item-categories/999', 'PATCH', { name: '食費' })).toEqual([404, 'not_found'])
    expect(await err('/api/item-categories/19', 'PATCH', { name: '食費', retired: true })).toEqual([409, 'system_category'])
    expect(await err('/api/item-categories/2', 'PATCH', { name: '食費' })).toEqual([409, 'duplicate_name'])
  })
  it('並びを入れ直す: すべての商品カテゴリを 1 回ずつ渡すと、その順で返る。足りない・知らない id は 409、重なりは 400', async () => {
    const list = async () => (await (await get('/api/item-categories')).json<{ itemCategories: { id: number }[] }>()).itemCategories.map((c) => c.id)
    const before = await list()
    const reversed = [...before].reverse()
    expect((await request('/api/item-categories/order', json('PUT', { ids: reversed }))).status).toBe(200)
    expect(await list()).toEqual(reversed)
    const err = async (body: unknown) => {
      const res = await request('/api/item-categories/order', json('PUT', body))
      return [res.status, (await res.json<{ error: string }>()).error]
    }
    expect(await err({ ids: [...before, before[0]] })).toEqual([400, 'invalid_body'])
    expect(await err({ ids: 'x' })).toEqual([400, 'invalid_body'])
    expect(await err({ ids: before.slice(1) })).toEqual([409, 'order_mismatch'])
    expect(await err({ ids: [...before.slice(1), 9999] })).toEqual([409, 'order_mismatch'])
    expect(await list()).toEqual(reversed)
    expect((await request('/api/item-categories/order', json('PUT', { ids: before }))).status).toBe(200)
    expect(await list()).toEqual(before)
  })
  it('やめた商品カテゴリは新しい支出に使えない', async () => {
    await request('/api/item-categories/12', json('PATCH', { retired: true }))
    try {
      const res = await request(
        '/api/expenses',
        json('POST', {
          clientRequestId: `m-${++seq}`,
          receiptId: null,
          occurredOn: '2026-10-01',
          storeName: 's',
          paymentMethod: 'household_other', fromAssetId: null,
          items: [{ name: 'x', itemCategoryId: 12, taxRate: null, baseAmount: 100 }],
          adjustments: [],
        }),
      )
      expect(res.status).toBe(400)
    } finally {
      await request('/api/item-categories/12', json('PATCH', { retired: false })) // 落ちても後のテストにやめた商品カテゴリを残さない
    }
  })
})

describe('集計と予算', () => {
  it('月の商品カテゴリ別の合計と、その月に効く予算', async () => {
    await expense('2026-09-30', [[1, 500]])
    await expense('2026-10-01', [[1, 1000], [3, 300]])
    await expense('2026-10-31', [[1, 200]])
    await expense('2026-11-01', [[1, 700]])
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-08', amount: 30000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-11', amount: 40000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 3, fromMonth: '2026-10', amount: null }))
    const oct = await (await get('/api/summary?month=2026-10')).json<{ itemCategories: { itemCategoryId: number; kind: string; amount: number; budget: number | null }[] }>()
    expect(oct).not.toHaveProperty('total') // 合計を種類で分けるのは画面(表 G・表 H)
    expect(oct.itemCategories.find((c) => c.itemCategoryId === 1)).toMatchObject({ kind: 'variable', amount: 1200, budget: 30000 })
    expect(oct.itemCategories.find((c) => c.itemCategoryId === 4)).toMatchObject({ kind: 'fixed', amount: 0 })
    expect(oct.itemCategories.find((c) => c.itemCategoryId === 3)).toMatchObject({ amount: 300, budget: null })
    const nov = await (await get('/api/summary?month=2026-11')).json<{ itemCategories: { itemCategoryId: number; budget: number | null }[] }>()
    expect(nov.itemCategories.find((c) => c.itemCategoryId === 1)!.budget).toBe(40000)
  })
  it('月ごとの推移は月をまたいで累計しない', async () => {
    await expense('2026-09-10', [[1, 500]])
    await expense('2026-10-10', [[1, 200]])
    const { points } = await (await get('/api/summary/trend?from=2026-09&to=2026-10')).json<{ points: { month: string; itemCategoryId: number; amount: number }[] }>()
    expect(points).toEqual([
      { month: '2026-09', itemCategoryId: 1, kind: 'variable', amount: 500 },
      { month: '2026-10', itemCategoryId: 1, kind: 'variable', amount: 200 },
    ])
  })
  it('推移の応答に、最後の月の商品カテゴリごとの額と予算(表 G を分ける)と商品カテゴリの名前を添える', async () => {
    await expense('2026-10-10', [[1, 200]])
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-10', amount: 30000 }))
    const body = await (await get('/api/summary/trend?from=2026-09&to=2026-10')).json<{
      lastMonth: { itemCategoryId: number; amount: number; budget: number | null }[]
      itemCategories: { id: number; name: string; kind: string }[]
    }>()
    expect(body.lastMonth.find((c) => c.itemCategoryId === 1)).toMatchObject({ amount: 200, budget: 30000 })
    expect(body.itemCategories.find((c) => c.id === 14)).toEqual({ id: 14, name: '旅行', kind: 'extra' })
  })
  it('12 月の集計と推移は翌年の 1/1 を含まない(境の前後)', async () => {
    await expense('2024-11-30', [[14, 1]])
    await expense('2024-12-01', [[14, 10]])
    await expense('2024-12-31', [[14, 100]])
    await expense('2025-01-01', [[14, 1000]])
    const dec = await (await get('/api/summary?month=2024-12')).json<{ itemCategories: { itemCategoryId: number; kind: string; amount: number }[] }>()
    expect(dec.itemCategories.find((c) => c.itemCategoryId === 14)).toMatchObject({ kind: 'extra', amount: 110 })
    const { points } = await (await get('/api/summary/trend?from=2024-12&to=2024-12')).json<{ points: { amount: number }[] }>()
    expect(points.map((p) => p.amount)).toEqual([110])
  })
  it('読めない月は 400', async () => {
    expect((await get('/api/summary?month=2024-13')).status).toBe(400)
  })
  it('商品カテゴリごとの総計: 月の範囲 [from, to] は始めの月の 1 日から終わりの月の末日まで(境の前後・年をまたぐ・1 か月)', async () => {
    await expense('2023-12-31', [[14, 100]])
    await expense('2024-01-01', [[14, 1000], [1, 50]])
    await expense('2024-02-29', [[14, 2000]])
    await expense('2024-03-01', [[14, 4000]])
    type T = { from: string; to: string; firstMonth: string | null; itemCategories: { itemCategoryId: number; kind: string; amount: number }[] }
    const amount = (r: T, id: number) => r.itemCategories.find((c) => c.itemCategoryId === id)?.amount
    const jan = await (await get('/api/summary/totals?from=2024-01&to=2024-02')).json<T>()
    expect(jan).toMatchObject({ from: '2024-01', to: '2024-02' })
    expect(jan.itemCategories.find((c) => c.itemCategoryId === 14)).toMatchObject({ kind: 'extra', amount: 3000 })
    expect(amount(jan, 1)).toBe(50)
    expect(amount(await (await get('/api/summary/totals?from=2024-02&to=2024-02')).json<T>(), 14)).toBe(2000)
    expect(amount(await (await get('/api/summary/totals?from=2023-12&to=2024-03')).json<T>(), 14)).toBe(7100)
    // 記録のいちばん古い月(画面が選べる始めの月)。beforeEach で支出を消すので、この中のいちばん古い 2023-12-31 の月
    expect(jan.firstMonth).toBe('2023-12')
    // 始めが終わりより後・月の形でない・片方が無いは断る
    for (const q of ['from=2024-03&to=2024-02', 'from=2024-1&to=2024-02', 'to=2024-02', '']) expect((await get(`/api/summary/totals?${q}`)).status).toBe(400)
  })
  it('やめた商品カテゴリは額が 0 でないときだけ出る(総計・月の集計)', async () => {
    await expense('2026-03-01', [[12, 300]])
    await request('/api/item-categories/12', json('PATCH', { retired: true }))
    await request('/api/item-categories/11', json('PATCH', { retired: true }))
    try {
      type T = { itemCategories: { itemCategoryId: number }[] }
      const ids = async (path: string) => (await (await get(path)).json<T>()).itemCategories.map((c) => c.itemCategoryId)
      for (const path of ['/api/summary/totals?from=2026-01&to=2026-12', '/api/summary?month=2026-03']) {
        expect(await ids(path)).toContain(12)
        expect(await ids(path)).not.toContain(11)
      }
      expect(await ids('/api/summary?month=2026-04')).not.toContain(12) // その月の額が 0 なら出ない(§4.2)
    } finally {
      await request('/api/item-categories/12', json('PATCH', { retired: false }))
      await request('/api/item-categories/11', json('PATCH', { retired: false }))
    }
  })
})

describe('予算は変動費の商品カテゴリだけ(§4.11)', () => {
  it('固定費・特別費の商品カテゴリへの予算は 409 budget_not_variable(額を消す null も)。無い商品カテゴリは 400 invalid_item_category が先', async () => {
    const put = async (itemCategoryId: number, amount: number | null) => {
      const res = await request('/api/budgets', json('PUT', { itemCategoryId, fromMonth: '2026-11', amount }))
      return [res.status, (await res.json<{ error?: string; ok?: boolean }>()).error ?? 'ok']
    }
    expect(await put(4, 101500)).toEqual([409, 'budget_not_variable']) // 家賃(固定費)
    expect(await put(14, 30000)).toEqual([409, 'budget_not_variable']) // 特別費
    expect(await put(4, null)).toEqual([409, 'budget_not_variable'])
    expect(await put(9999, 100)).toEqual([400, 'invalid_item_category'])
    expect(await put(1, 30000)).toEqual([200, 'ok'])
    type P = { itemCategories: { id: number; budget: number | null }[] }
    const p = await (await get('/api/prefs?month=2026-11')).json<P>()
    expect([4, 14, 1].map((id) => p.itemCategories.find((c) => c.id === id)!.budget)).toEqual([null, null, 30000])
    // 断った分は額が NULL の行も書いていない(読む口は NULL の行と行の無いことを分けない)
    expect(await budgetRowCount([4, 14], '2026-11')).toBe(0)
  })
})

describe('種類を変えると、その月から予算なし(§1.4・§4.11)', () => {
  it('変動費 → 固定費 → 変動費と戻しても、前の予算は出てこない', async () => {
    const month = jstDate().slice(0, 7)
    const { id } = await (await request('/api/item-categories', json('POST', { name: '習い事', kind: 'variable' }))).json<{ id: number }>()
    await request('/api/budgets', json('PUT', { itemCategoryId: id, fromMonth: '2026-01', amount: 8000 }))
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { kind: 'fixed' }))).status).toBe(200)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { kind: 'variable' }))).status).toBe(200)
    type P = { itemCategories: { id: number; budget: number | null }[] }
    expect((await (await get(`/api/prefs?month=${month}`)).json<P>()).itemCategories.find((c) => c.id === id)!.budget).toBeNull()
    // 種類を変えない直し(名前だけ)は予算を消さない
    await request('/api/budgets', json('PUT', { itemCategoryId: id, fromMonth: month, amount: 9000 }))
    await request(`/api/item-categories/${id}`, json('PATCH', { name: '習い事2', kind: 'variable' }))
    expect((await (await get(`/api/prefs?month=${month}`)).json<P>()).itemCategories.find((c) => c.id === id)!.budget).toBe(9000)
  })
})

describe('商品カテゴリと予算の画面の口(データと照合 §4.11)', () => {
  type Prefs = { month: string; itemCategories: { id: number; name: string; kind: string; retired: boolean; systemRole: string | null; budget: number | null; budgetFrom: string | null }[] }
  const prefsOf = async (month: string, id: number) => (await (await get(`/api/prefs?month=${month}`)).json<Prefs>()).itemCategories.find((c) => c.id === id)!
  it('予算は入れた月から次に入れた月の前まで効き、どの月から続く額かを添える(先の月にも入れられる。§1.4)', async () => {
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-08', amount: 30000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-11', amount: 12000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-12', amount: null }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2027-02', amount: 40000 }))
    expect(await prefsOf('2026-07', 1)).toMatchObject({ budget: null, budgetFrom: null })
    expect(await prefsOf('2026-10', 1)).toMatchObject({ budget: 30000, budgetFrom: '2026-08' })
    expect(await prefsOf('2026-11', 1)).toMatchObject({ budget: 12000, budgetFrom: '2026-11' })
    expect(await prefsOf('2027-01', 1)).toMatchObject({ budget: null, budgetFrom: '2026-12' })
    expect(await prefsOf('2027-03', 1)).toMatchObject({ budget: 40000, budgetFrom: '2027-02' })
  })
  it('やめる・種類を変えると、その月から予算なしにし、先の月に入れた予算の行も消す(前の月は当時のまま。戻しても戻らない)', async () => {
    const thisMonth = jstDate().slice(0, 7)
    for (const [id, change] of [[1, { retired: true }], [2, { kind: 'fixed' }]] as const) {
      await request('/api/budgets', json('PUT', { itemCategoryId: id, fromMonth: addMonths(thisMonth, -1), amount: 30000 }))
      await request('/api/budgets', json('PUT', { itemCategoryId: id, fromMonth: addMonths(thisMonth, 2), amount: 40000 }))
      expect((await request(`/api/item-categories/${id}`, json('PATCH', change))).status).toBe(200)
      try {
        expect(await prefsOf(addMonths(thisMonth, -1), id)).toMatchObject({ budget: 30000 })
        expect(await prefsOf(thisMonth, id)).toMatchObject({ budget: null, budgetFrom: thisMonth })
        expect(await prefsOf(addMonths(thisMonth, 3), id)).toMatchObject({ budget: null, budgetFrom: thisMonth })
        expect(await budgetRowCount([id], addMonths(thisMonth, 2))).toBe(0)
      } finally {
        await request(`/api/item-categories/${id}`, json('PATCH', 'retired' in change ? { retired: false } : { kind: 'variable' }))
      }
      expect(await prefsOf(addMonths(thisMonth, 3), id)).toMatchObject({ budget: null })
    }
  })
  it('やめた商品カテゴリも返し、その月に効く予算を添える(やめると、やめた月から予算なし。前の月は当時の予算のまま)', async () => {
    const thisMonth = jstDate().slice(0, 7)
    const prev = new Date(Date.parse(`${thisMonth}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 7)
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-08', amount: 30000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2099-12', amount: 40000 }))
    await request('/api/budgets', json('PUT', { itemCategoryId: 12, fromMonth: '2026-08', amount: 5000 }))
    expect((await request('/api/item-categories/12', json('PATCH', { retired: true }))).status).toBe(200)
    try {
      const p = await (await get(`/api/prefs?month=${thisMonth}`)).json<Prefs>()
      expect(p.month).toBe(thisMonth)
      expect(p.itemCategories.find((c) => c.id === 1)).toMatchObject({ name: '食費', kind: 'variable', retired: false, budget: 30000 })
      expect(p.itemCategories.find((c) => c.id === 12)).toMatchObject({ retired: true, budget: null })
      expect(p.itemCategories.find((c) => c.systemRole === 'uncategorized')).toMatchObject({ name: '未分類', budget: null })
      // 前の月: やめた商品カテゴリの予算は当時のまま。その月に使っていなくても、月の集計に予算つきで残る(予算の計が後から変わらない)
      expect((await (await get(`/api/prefs?month=${prev}`)).json<Prefs>()).itemCategories.find((c) => c.id === 12)).toMatchObject({ budget: 5000 })
      type S = { itemCategories: { itemCategoryId: number; amount: number; budget: number | null }[] }
      const past = await (await get(`/api/summary?month=${prev}`)).json<S>()
      expect(past.itemCategories.find((c) => c.itemCategoryId === 12)).toMatchObject({ amount: 0, budget: 5000 })
      const now = await (await get(`/api/summary?month=${thisMonth}`)).json<S>()
      expect(now.itemCategories.find((c) => c.itemCategoryId === 12)).toBeUndefined()
      // 戻しても予算は戻らない(入れ直す)
      await request('/api/item-categories/12', json('PATCH', { retired: false }))
      expect((await (await get(`/api/prefs?month=${thisMonth}`)).json<Prefs>()).itemCategories.find((c) => c.id === 12)).toMatchObject({ budget: null })
      expect((await get('/api/prefs?month=2026-13')).status).toBe(400)
    } finally {
      await request('/api/item-categories/12', json('PATCH', { retired: false }))
    }
  })
})
