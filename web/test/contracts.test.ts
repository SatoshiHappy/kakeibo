// 口と画面の契約(shared/contracts。基盤 §8.4 の E2)。
// 1) Worker のルートと契約の対応表の鍵が一致する 2) このファイルで全部の鍵を 1 回以上、成功の応答で呼び、契約に通す(request が通す = helpers.ts)。
// ほかのテストも request を通るので、そこでの成功の応答も契約に通っている(このファイルは「全部の鍵」を数えるため)
import { env } from 'cloudflare:test'
import { MockLanguageModelV4 } from 'ai/test'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { contracts, type ContractKey } from '../shared/contracts'
import { models } from '../worker/ai/model'
import { buildApi } from '../worker/app'
import { CELEBRATION_PHOTO_KEY } from '../worker/routes/celebration'
import { jstDate } from '../shared/dates'
import { addUser, clearTables, statementRowsInDb } from './db'
import { accessToken, calledContracts, deletePathOf, request, serveTestCerts, statementCsv, uploadReceipt, versionOf } from './helpers'

let token: string
let seq = 0
const send = async (method: string, path: string, body?: unknown) => {
  const res = await request(path, {
    method,
    headers: { 'cf-access-jwt-assertion': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  expect(res.ok, `${method} ${path} → ${res.status}`).toBe(true)
  return res
}
const sendJson = async <T,>(method: string, path: string, body?: unknown) => (await (await send(method, path, body)).json()) as T

const thisMonth = jstDate().slice(0, 7)
const [y, m] = thisMonth.split('-').map(Number) as [number, number]
const prevMonth = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)
const day = (d: number) => `${prevMonth}-${String(d).padStart(2, '0')}`

const saveExpense = async (occurredOn: string, amount: number, paymentMethod = 'rakuten_card') =>
  (
    await sendJson<{ id: number }>('POST', '/api/expenses', {
      clientRequestId: `c-${++seq}`,
      receiptId: null,
      occurredOn,
      storeName: '店',
      paymentMethod,
      items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: amount }],
      adjustments: [],
    })
  ).id
const importCsv = async (lines: { date: string; amount: number }[]) => {
  const form = new FormData()
  form.set('file', new File([statementCsv(lines, thisMonth)], 'a.csv'))
  const res = await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
  expect(res.status).toBe(201)
}

beforeAll(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'stock_moves', 'stock_items', 'recurring_entries', 'budgets')
})

describe('契約の対応表', () => {
  it('Worker のルート(中間の処理を除く)と対応表の鍵が一致する', () => {
    const routes = new Set(
      buildApi(async (_c, next) => next(), { frozen: () => false })
        .routes.filter((r) => r.method !== 'ALL')
        .map((r) => `${r.method} ${r.path.replace(/\{[^}]*\}/g, '')}`),
    )
    expect([...routes].sort()).toEqual(Object.keys(contracts).sort())
  })
})

describe('全部の鍵を成功の応答で呼び、契約に通す', () => {
  it('利用者・ホーム・入力の画面・集計', async () => {
    await send('GET', '/api/me')
    await send('GET', `/api/home?month=${thisMonth}`)
    await send('GET', '/api/expense-form')
    await send('GET', '/api/payment-methods')
    await send('GET', `/api/prefs?month=${thisMonth}`)
    await send('PUT', '/api/budgets', { itemCategoryId: 1, fromMonth: thisMonth, amount: 30000 })
    await send('GET', `/api/summary?month=${thisMonth}`)
    await send('GET', '/api/summary/totals')
    await send('GET', `/api/summary/trend?from=${prevMonth}&to=${thisMonth}`)
    // 口座の内訳(表 AD)。残高を入れた後のホームは内訳を返す
    await send('PUT', '/api/contributions/emergency-fund', { amount: 10000 })
    await send('POST', '/api/account/balance', { amount: 100000 })
    await send('GET', `/api/home?month=${thisMonth}`)
  })

  it('商品カテゴリ', async () => {
    const { itemCategories } = await sendJson<{ itemCategories: { id: number }[] }>('GET', '/api/item-categories')
    const { id } = await sendJson<{ id: number }>('POST', '/api/item-categories', { name: `契約${++seq}`, kind: 'variable' })
    await send('PATCH', `/api/item-categories/${id}`, { name: `契約${++seq}` })
    await send('PUT', '/api/item-categories/order', { ids: [...itemCategories.map((c) => c.id), id] })
  })

  it('支出', async () => {
    const id = await saveExpense(day(3), 500, 'household_other')
    await send('GET', `/api/expenses?month=${prevMonth}`)
    await send('GET', `/api/expenses/${id}`)
    await send('PUT', `/api/expenses/${id}`, {
      baseUpdatedAt: await versionOf(id, token),
      occurredOn: day(3),
      storeName: '店',
      paymentMethod: 'household_other', fromAssetId: null,
      items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 600, stockItemId: null, stockQuantity: null }],
      adjustments: [],
    })
    await send('PATCH', `/api/expenses/${id}/items/1`, { itemCategoryId: 2, baseUpdatedAt: await versionOf(id, token) })
    await send('DELETE', await deletePathOf(id, token))
  })

  it('在庫', async () => {
    await send('GET', '/api/stock')
    const { id } = await sendJson<{ id: number }>('POST', '/api/stock', { name: `品物${++seq}`, count: 2 })
    await send('PATCH', `/api/stock/${id}`, { notifyDays: 5 })
    await send('POST', `/api/stock/${id}/count`, { count: 3 })
    const { moveId } = await sendJson<{ moveId: number }>('POST', `/api/stock/${id}/use`, {})
    await send('DELETE', `/api/stock/${id}/moves/${moveId}`)
  })

  it('家族の ToDo と開いている画面への知らせ', async () => {
    const { id } = await sendJson<{ id: number }>('POST', '/api/todos', { title: '牛乳', category: 'shop', dueOn: null, priority: false, notify: null })
    await send('PATCH', `/api/todos/${id}`, { title: '牛乳 2 本', category: 'shop', dueOn: '2026-12-10', priority: true })
    await send('PUT', `/api/todos/${id}/done`, { done: true })
    await send('DELETE', `/api/todos/${id}`)
    const live = await request('/api/live', { headers: { 'cf-access-jwt-assertion': token, upgrade: 'websocket' } })
    expect(live.status).toBe(101)
    live.webSocket?.accept()
    live.webSocket?.close()
  })

  it('通知の購読', async () => {
    await send('GET', '/api/push/key')
    const endpoint = 'https://web.push.apple.com/contract'
    await send('PUT', '/api/push/subscriptions', { endpoint, keys: { p256dh: 'p', auth: 'a' } })
    await send('DELETE', '/api/push/subscriptions', { endpoint })
  })

  it('繰り返し入力', async () => {
    const { id } = await sendJson<{ id: number }>('POST', '/api/recurring', {
      clientRequestId: `r-${++seq}`,
      name: '家賃',
      itemCategoryId: 4,
      amount: 101500,
      paymentMethod: 'household_other', fromAssetId: null,
      dayOfMonth: 27,
    })
    const { today, items } = await sendJson<{ today: string; items: { id: number; updatedAt: string }[] }>('GET', '/api/recurring')
    const baseUpdatedAt = items.find((i) => i.id === id)!.updatedAt
    await send('PUT', `/api/recurring/${id}`, { name: '家賃', itemCategoryId: 4, amount: 99000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27, nextOn: today, baseUpdatedAt })
    await send('DELETE', `/api/recurring/${id}`)
  })

  it('振込(負担額・振込の記録)', async () => {
    const { id } = await sendJson<{ id: number }>('GET', '/api/me')
    await send('PUT', `/api/contributions/${id}`, { fromMonth: thisMonth, contribution: 1000 })
    await send('PUT', '/api/contributions/wedding-fund', { fromMonth: thisMonth, amount: 500 })
    const { members } = await sendJson<{ members: { userId: number; next: { month: string } | null }[] }>('GET', '/api/contributions')
    const month = members.find((x) => x.userId === id)!.next!.month
    await send('POST', `/api/contributions/${id}/payments`, { month, paid: 1000 })
    const after = await sendJson<{ members: { userId: number; payments: { month: string; createdAt: string }[] }[] }>('GET', '/api/contributions')
    const p = after.members.find((x) => x.userId === id)!.payments[0]!
    await send('DELETE', `/api/contributions/${id}/payments/${p.month}?createdAt=${encodeURIComponent(p.createdAt)}`)
    await send('PUT', `/api/contributions/${id}`, { fromMonth: thisMonth, contribution: null })
  })

  it('金融機関の明細の取り込みと要確認', async () => {
    await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports')
    // 紐づけ: 日付のずれた候補(表 L の L1)
    const a = await saveExpense(day(10), 500)
    await importCsv([{ date: day(12), amount: 500 }])
    await send('GET', '/api/statements')
    await send('GET', '/api/review')
    const [ra] = (await statementRowsInDb()).map((r) => r.id)
    await send('GET', `/api/review/search?statementRow=${ra}`)
    await send('POST', '/api/review/link', { statementRowId: ra, expenseId: a })
    // 金額不一致 → このまま(ack-diff)・別の買い物(reject)
    const b = await saveExpense(day(14), 1000)
    await importCsv([{ date: day(16), amount: 1001 }])
    const rb = (await statementRowsInDb()).find((r) => r.amount === 1001)!.id
    await send('POST', '/api/review/link', { statementRowId: rb, expenseId: b })
    await send('POST', '/api/review/ack-diff', { expenseId: b })
    await send('POST', '/api/review/reject', { statementRowId: rb, expenseId: b })
    // どれでもない → 明細未検出を確かめた(ack-no-statement)
    const c = await saveExpense(day(18), 700)
    await importCsv([{ date: day(20), amount: 700 }])
    const rc = (await statementRowsInDb()).find((r) => r.amount === 700)!.id
    await send('POST', '/api/review/none', { statementRowId: rc })
    await send('POST', '/api/review/ack-no-statement', { expenseId: c })
  })

  it('レシート', async () => {
    const read = {
      storeName: '店',
      purchasedOn: day(5),
      paymentMethod: 'household_other', fromAssetId: null,
      items: [{ name: '牛乳', baseAmount: 200, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
      adjustments: [],
      printedTotal: 216,
    }
    vi.spyOn(models, 'languageModel').mockImplementation(
      () =>
        new MockLanguageModelV4({
          doGenerate: async () => ({
            content: [{ type: 'text' as const, text: JSON.stringify(read) }],
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
            warnings: [],
          }),
        }),
    )
    const id = await uploadReceipt(token, `rc-${++seq}`)
    await send('GET', '/api/receipts')
    await send('GET', `/api/receipts/${id}`)
    await send('GET', `/api/receipts/${id}/images/1`)
    // 振込のお祝いの写真(R2 に置いたときだけ 200)
    await env.RECEIPTS.put(CELEBRATION_PHOTO_KEY, new Uint8Array([1, 2, 3]))
    try {
      await send('GET', '/api/celebration/photo')
    } finally {
      await env.RECEIPTS.delete(CELEBRATION_PHOTO_KEY)
    }
    await send('POST', `/api/receipts/${id}/read`)
    await send('DELETE', `/api/receipts/${id}`)
  })

  it('外の AI の口(MCP)', async () => {
    const res = await request('/api/mcp', {
      method: 'POST',
      headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(res.status).toBe(200)
  })

  it('対応表の全部の鍵を呼んだ', () => {
    const missing = (Object.keys(contracts) as ContractKey[]).filter((k) => !calledContracts.has(k))
    expect(missing).toEqual([])
  })
})
