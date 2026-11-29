// 確かめて保存の画面の口(データと照合 §4.7)
import { beforeEach, describe, expect, it } from 'vitest'
import { claimVersion, isRefusedEdit } from '../worker/db/entries'
import { deleteItems, insertItem } from '../worker/db/items'
import { jstDate } from '../shared/dates'
import { accessToken, deletePathOf, request, serveTestCerts, uploadReceipt, versionOf } from './helpers'
import { addUser, clearTables, countRows, createdAtOf, runWrites, setExpenseVersion, unretireItemCategories } from './db'

let token: string
let seq = 0
const headers = () => ({ 'cf-access-jwt-assertion': token, 'content-type': 'application/json' })
const get = (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })
const retireItemCategory = async (id: number) =>
  expect((await request(`/api/item-categories/${id}`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ retired: true }) })).status).toBe(200)
const storeNameOf = async (id: number) => (await (await get(`/api/expenses/${id}`)).json<{ storeName: string }>()).storeName

type Form = {
  itemCategories: { id: number; name: string; retired: boolean; systemRole: string | null }[]
  paymentMethods: { code: string; label: string; cardCompatible: boolean }[]
  paidFrom: { paymentMethod: string; fromAssetId: number | null; label: string }[]
  wallets: { id: number; name: string }[]
  stockItems: { id: number; name: string; retired: boolean }[]
  receipt: { id: number; expenseId: number | null } | null
  expense: { id: number; receiptId: number | null; items: { itemCategoryId: number; stockItemId: number | null }[] } | null
}

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'receipt_images', 'receipts', 'stock_moves', 'stock_items', 'budgets')
  await unretireItemCategories()
})

const receipt = () => uploadReceipt(token, `f-${++seq}`)

async function expense(receiptId: number | null, itemCategoryId: number, stockItemId: number | null = null) {
  const res = await request('/api/expenses', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      clientRequestId: `fe-${++seq}`,
      receiptId,
      occurredOn: '2026-11-03',
      storeName: 's',
      paymentMethod: 'household_other', fromAssetId: null,
      items: [{ name: 'x', itemCategoryId, taxRate: null, baseAmount: 100, stockItemId, stockQuantity: stockItemId === null ? null : 1 }],
      adjustments: [],
    }),
  })
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}

describe('確かめて保存の画面の口', () => {
  it('引数は receipt と expense のどちらか 1 つまで。数でなければ 400', async () => {
    expect((await get('/api/expense-form?receipt=1&expense=1')).status).toBe(400)
    expect((await get('/api/expense-form?receipt=x')).status).toBe(400)
  })
  it('表 V の V8: 下書き・支出が無ければ 404', async () => {
    expect((await get('/api/expense-form?receipt=999999')).status).toBe(404)
    expect((await get('/api/expense-form?expense=999999')).status).toBe(404)
  })
  it('下書きから保存: 下書きが無ければ 404 receipt_not_found、もう保存した下書きを別の要求で保存すると 409 receipt_already_saved(何も作らない)', async () => {
    const save = (receiptId: number) =>
      request('/api/expenses', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ clientRequestId: `fe-${++seq}`, receiptId, occurredOn: '2026-11-03', storeName: 's', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100 }], adjustments: [] }),
      })
    const outcome = async (res: Response) => ({ status: res.status, body: await res.json() })
    expect(await outcome(await save(999999))).toEqual({ status: 404, body: { error: 'receipt_not_found' } })
    const r = await receipt()
    await expense(r, 1)
    const before = await countRows('entries')
    expect(await outcome(await save(r))).toEqual({ status: 409, body: { error: 'receipt_already_saved' } })
    expect(await countRows('entries')).toBe(before)
  })
  it('手入力: レシートも支出も null。商品カテゴリ・在庫の品物はやめていないものだけ。決済方法は全部(名前を引く)・支払元の選択肢は選べるものだけ', async () => {
    await retireItemCategory(2)
    const f = await (await get('/api/expense-form')).json<Form>()
    expect(f.receipt).toBeNull()
    expect(f.expense).toBeNull()
    expect(f.itemCategories.map((c) => c.id)).not.toContain(2)
    expect(f.itemCategories.find((c) => c.systemRole === 'uncategorized')).toMatchObject({ name: '未分類' })
    expect(f.paymentMethods.map((p) => p.code)).toEqual(['rakuten_card', 'wallet', 'household_other', 'credit', 'unknown', 'other_card', 'cash', 'bank_transfer', 'emoney', 'point', 'other'])
    // 表 PF の脚注: 楽天カード・ログインした人の財布が先の人の財布・その他の家計
    const myName = (await (await get('/api/me')).json<{ displayName: string }>()).displayName
    const me = f.wallets.find((w) => w.name === `${myName}の財布`)!
    expect(f.paidFrom[0]).toEqual({ paymentMethod: 'rakuten_card', fromAssetId: null, label: '楽天カード' })
    expect(f.paidFrom[1]).toEqual({ paymentMethod: 'wallet', fromAssetId: me.id, label: me.name })
    expect(f.paidFrom.at(-1)).toEqual({ paymentMethod: 'household_other', fromAssetId: null, label: 'その他の家計' })
    expect(f.paidFrom.filter((o) => o.paymentMethod === 'wallet')).toHaveLength(f.wallets.length)
  })
  it('下書き: レシートを返す(もう保存したなら expenseId が入る = V4 の手がかり)', async () => {
    const r = await receipt()
    expect((await (await get(`/api/expense-form?receipt=${r}`)).json<Form>()).receipt).toMatchObject({ id: r, expenseId: null })
    const e = await expense(r, 1)
    expect((await (await get(`/api/expense-form?receipt=${r}`)).json<Form>()).receipt).toMatchObject({ id: r, expenseId: e })
  })
  it('支出を直す: 支出とそのレシートを返し、今付いているやめた商品カテゴリ・品物も選べる', async () => {
    const r = await receipt()
    const s = await request('/api/stock', { method: 'POST', headers: headers(), body: JSON.stringify({ name: '紙', count: 0 }) })
    const stockId = (await s.json<{ id: number }>()).id
    const e = await expense(r, 2, stockId)
    for (const c of [2, 3]) await retireItemCategory(c)
    expect((await request(`/api/stock/${stockId}`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ retired: true }) })).status).toBe(200)
    const f = await (await get(`/api/expense-form?expense=${e}`)).json<Form>()
    expect(f.expense).toMatchObject({ id: e, receiptId: r })
    expect(f.receipt).toMatchObject({ id: r, expenseId: e })
    expect(f.itemCategories.find((c) => c.id === 2)).toMatchObject({ retired: true })
    expect(f.itemCategories.map((c) => c.id)).not.toContain(3)
    expect(f.stockItems).toEqual([{ id: stockId, name: '紙', retired: true }])
  })
})

describe('保存の送り直し(§4.7)', () => {
  it('同じ clientRequestId の 2 回目は前の支出の id と reused を 200 で返し、支出を増やさない', async () => {
    const body = {
      clientRequestId: 'resend-1',
      receiptId: null,
      occurredOn: '2026-11-03',
      storeName: 's',
      paymentMethod: 'household_other', fromAssetId: null,
      items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }],
      adjustments: [],
    }
    const send = (b: unknown) => request('/api/expenses', { method: 'POST', headers: headers(), body: JSON.stringify(b) })
    const first = await send(body)
    expect(first.status).toBe(201)
    const { id } = await first.json<{ id: number }>()
    const again = await send({ ...body, items: [{ ...body.items[0], baseAmount: 90 }] })
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ id, reused: true, updatedAt: await versionOf(id, token) })
    expect(await countRows('entries')).toBe(1)
  })
})

describe('保存の口の検査(§1.6)', () => {
  const base = (over: Record<string, unknown> = {}) => ({
    clientRequestId: `chk-${++seq}`,
    receiptId: null,
    occurredOn: '2026-11-03',
    storeName: 's',
    paymentMethod: 'household_other', fromAssetId: null,
    items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null }],
    adjustments: [],
    ...over,
  })
  const post = (b: unknown) => request('/api/expenses', { method: 'POST', headers: headers(), body: JSON.stringify(b) })
  // 版は今のもの(テストで上書きできる)
  const put = async (id: number, b: object) => request(`/api/expenses/${id}`, { method: 'PUT', headers: headers(), body: JSON.stringify({ baseUpdatedAt: await versionOf(id, token), ...b }) })
  const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

  it('日付: 今日(日本時間)までは保存でき、明日は future_date で断る(作る・直すとも)', async () => {
    const today = jstDate()
    expect((await post(base({ occurredOn: addDay(today, -1) }))).status).toBe(201)
    const res = await post(base({ occurredOn: today }))
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    const tomorrow = await post(base({ occurredOn: addDay(today, 1) }))
    expect(tomorrow.status).toBe(400)
    expect(await tomorrow.json()).toEqual({ error: 'future_date' })
    const { clientRequestId: _c, receiptId: _r, ...body } = base()
    expect(await (await put(id, { ...body, occurredOn: addDay(today, 1) })).json()).toEqual({ error: 'future_date' })
  })
  it('同時の直し: 開いた時の版(baseUpdatedAt)が今と違えば 409 changed で何も書かない。版が無ければ 400。送り直しの応答は版を返す', async () => {
    const first = base({ occurredOn: '2026-10-01', storeName: '前' })
    const { id } = await (await post(first)).json<{ id: number }>()
    const opened = await versionOf(id, token) // 2 人が同じ版で開いた
    const { clientRequestId: _c, receiptId: _r, ...body } = base({ occurredOn: '2026-10-01' })
    expect((await put(id, { ...body, storeName: 'さとの直し', baseUpdatedAt: opened })).status).toBe(200)
    const late = await put(id, { ...body, storeName: 'みさの直し', baseUpdatedAt: opened })
    expect(late.status).toBe(409)
    expect(await late.json()).toEqual({ error: 'changed' })
    expect(await storeNameOf(id)).toBe('さとの直し')
    const { baseUpdatedAt: _b, ...noVersion } = { ...body, baseUpdatedAt: '' }
    expect((await request(`/api/expenses/${id}`, { method: 'PUT', headers: headers(), body: JSON.stringify(noVersion) })).status).toBe(400)
    // 送り直し(同じ clientRequestId)は reused と、作った時の版を返す(作った後に直されていれば、その版での直しは断られる)
    const created = await createdAtOf(id)
    const again = await post(first)
    expect(await again.json()).toEqual({ id, reused: true, updatedAt: created })
    expect((await put(id, { ...body, storeName: '送り直しの直し', baseUpdatedAt: created })).status).toBe(409)
  })
  it('同時の直し: 口の確かめの後・書く前に版が進んでいたら、batch ごと断って商品も消さない(claimVersion)', async () => {
    const { id } = await (await post(base({ occurredOn: '2026-10-02' }))).json<{ id: number }>()
    const opened = await versionOf(id, token)
    await setExpenseVersion(id, '2000-01-01T00:00:00Z') // ほかの直しが入った
    // 層の関数(claimVersion)が返す文を直接流して、版の守りを試す(口では書く前の割り込みを起こせない)。段 3・4 で層と一緒に動かす
    const write = runWrites(...claimVersion(id, { occurredOn: '2026-10-02', storeName: '遅れた直し', paymentMethod: 'household_other', fromAssetId: null, baseUpdatedAt: opened }, '2026-11-17T00:00:00Z'), deleteItems(id))
    const err = await write.then(() => null, (e: unknown) => e)
    expect(String(err)).toContain('NOT NULL constraint failed: entries.updated_at')
    expect(isRefusedEdit(err)).toBe(true)
    expect((await (await get(`/api/expenses/${id}`)).json<{ items: unknown[] }>()).items).toHaveLength(1)
    expect(await storeNameOf(id)).not.toBe('遅れた直し')
    // 読んだ版のままなら通る
    await runWrites(...claimVersion(id, { occurredOn: '2026-10-02', storeName: '間に合った直し', paymentMethod: 'household_other', fromAssetId: null, baseUpdatedAt: '2000-01-01T00:00:00Z' }, '2026-11-17T00:00:00Z'))
    expect(await versionOf(id, token)).toBe('2026-11-17T00:00:00Z')
  })
  it('同時の削除: 口の確かめの後・書く前にほかの端末が支出を消していたら、batch ごと断って何も入れない(口は changed で返す)', async () => {
    const b = base({ occurredOn: '2026-10-03' })
    const { id } = await (await post(b)).json<{ id: number }>()
    const opened = await versionOf(id, token)
    const before = await countRows('items')
    expect((await request(await deletePathOf(id, token), { method: 'DELETE', headers: headers() })).status).toBe(204)
    // 直す口が作る文(版の守り・商品の消しと入れ直し)を、消した後に流す
    const write = runWrites(
      ...claimVersion(id, { occurredOn: '2026-10-03', storeName: '消された後の直し', paymentMethod: 'household_other', fromAssetId: null, baseUpdatedAt: opened }, '2026-11-17T00:00:00Z'),
      deleteItems(id),
      insertItem(b.clientRequestId, { position: 1, name: '品物', itemCategoryId: 1, taxRate: null, baseAmount: 100, amount: 100, stockItemId: null, stockQuantity: null }),
    )
    const err = await write.then(() => null, (e: unknown) => e)
    expect(String(err)).toContain('NOT NULL constraint failed: items.entry_id')
    expect(isRefusedEdit(err)).toBe(true) // 口はこれで changed を返す
    expect(await countRows('items')).toBe(before - 1)
  })
  it('日付: 本当にない日(2026-02-29・2026-11-31)は 400 invalid_body。うるう日は通る', async () => {
    expect((await post(base({ occurredOn: '2026-02-29' }))).status).toBe(400)
    for (const occurredOn of ['2026-11-31', '2026-11-00', '2026-13-01', '2026-12-32']) expect((await post(base({ occurredOn }))).status).toBe(400)
    expect((await post(base({ occurredOn: '2024-02-29' }))).status).toBe(201)
  })
  it('在庫の品物は額が正の商品だけ(返品・0 円には付けられない)', async () => {
    const stock = (await (await request('/api/stock', { method: 'POST', headers: headers(), body: JSON.stringify({ name: '洗剤', count: 0 }) })).json<{ id: number }>()).id
    const item = (baseAmount: number) => [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount, stockItemId: stock, stockQuantity: 1 }]
    expect((await post(base({ items: item(-300) }))).status).toBe(400)
    expect((await post(base({ items: item(0) }))).status).toBe(400)
    expect((await post(base({ items: item(1) }))).status).toBe(201)
  })
  it('直す(PUT)は商品の在庫の欄を省けない(省くと黙って在庫の結び付きが外れるため)。作る(POST)は省ける', async () => {
    const { clientRequestId: _c, receiptId: _r, ...body } = base()
    const created = await post({ ...base(), items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100 }] })
    expect(created.status).toBe(201)
    const { id } = await created.json<{ id: number }>()
    expect((await put(id, { ...body, items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 100 }] })).status).toBe(400)
    expect((await put(id, body)).status).toBe(200)
  })
  it('商品の商品カテゴリだけ直す(PATCH): やめた商品カテゴリは、同じ支出のほかの商品に付いていれば使える', async () => {
    const created = await post(
      base({
        items: [
          { name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null },
          { name: 'b', itemCategoryId: 3, taxRate: null, baseAmount: 100, stockItemId: null, stockQuantity: null },
        ],
      }),
    )
    const { id } = await created.json<{ id: number }>()
    await retireItemCategory(3)
    const patch = async (position: number, itemCategoryId: number) =>
      request(`/api/expenses/${id}/items/${position}`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ itemCategoryId, baseUpdatedAt: await versionOf(id, token) }) })
    expect((await patch(1, 3)).status).toBe(200)
    expect((await patch(2, 4)).status).toBe(200)
    await retireItemCategory(4)
    // 4 はもうこの支出の商品 2 に付いているので使える。やめた 5 は付いていないので使えない
    expect((await patch(1, 4)).status).toBe(200)
    await retireItemCategory(5)
    expect((await patch(1, 5)).status).toBe(400)
  })
})
