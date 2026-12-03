// 要求ごとの本体の tx の回数(基盤 §9.2 の確かめ方 1。S2.5c): 契約のキーごとに期待の値を並べ、本体の DB の仕事が tx 1 回(か 0 回)であることを確かめる。
// 'R3' = 外を待つ API(tx → 待つ → tx。数えない。レシートの送信 = 行を入れる tx と置けた写真ごとの tx、読み取り = 回を決める tx と結果を書く tx、ToDo を足す = 足す tx と通知を送る判定の tx)、'まだ' = 1 回の形に移していない API(移したら数と呼び方を書く。'まだ' が 0 件で S2.5c の完了)。
// 入口(worker/auth.ts の storeEntry)が users を引く tx はちょうど 1 回で、本体の数から除く
import { assert, beforeAll, describe, expect, it } from 'vitest'
import type { ContractKey } from '../shared/contracts'
import { txStartedForTest } from '../worker/db/run'
import { accessToken, request, serveTestCerts, statementCsv, uploadReceipt } from './helpers'
import { addUser, seedRecurring, statementRowsInDb } from './db'
import { withHouseholdDb } from './store-db'
import { runRecurring } from '../worker/recurring'
import type { Bindings } from '../worker/types'
import { env } from 'cloudflare:workers'

/** 入口が users を引く tx の数(画面の API は users を書かない = 基盤 §9.2) */
const ENTRY_TX = 1
let token: string
const auth = () => ({ 'cf-access-jwt-assertion': token })
const json = (method: string, body: unknown) => ({ method, headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** 数える要求の本体の tx の数(準備の要求は request で送り、数えない) */
let measured: number[] = []
async function counted(path: string, init: RequestInit) {
  const before = txStartedForTest()
  const res = await request(path, init)
  measured.push(txStartedForTest() - before - ENTRY_TX)
  return res
}
const get = (path: string) => counted(path, { headers: auth() })
const send = (method: string, path: string, body?: unknown) => counted(path, body === undefined ? { method, headers: auth() } : json(method, body))
let seq = 0
/** 繰り返し入力を 1 つ登録して id と版を返す(準備) */
async function newRecurring() {
  const res = await request('/api/recurring', json('POST', { ...RECURRING, clientRequestId: `tx-count-${++seq}` }))
  const { id } = await res.json<{ id: number }>()
  const list = await (await request('/api/recurring', { headers: auth() })).json<{ items: { id: number; updatedAt: string }[] }>()
  return { id, updatedAt: list.items.find((i) => i.id === id)?.updatedAt }
}
/** 自分の振込の行(準備。負担額を入れてから読む) */
async function myContribution() {
  const me = await (await request('/api/me', { headers: auth() })).json<{ id: number }>()
  await request(`/api/contributions/${me.id}`, json('PUT', { fromMonth: '2026-11', contribution: 1000 }))
  const view = await (await request('/api/contributions', { headers: auth() })).json<{ members: { userId: number; next: { month: string } | null; payments: { month: string; createdAt: string }[] }[] }>()
  const mine = view.members.find((m) => m.userId === me.id)
  assert(mine)
  return { id: me.id, ...mine }
}
/** 支出を 1 つ作って id を返す(準備) */
const expenseBody = (clientRequestId: string) => ({ clientRequestId, receiptId: null, occurredOn: '2026-11-10', storeName: '店', paymentMethod: 'rakuten_card', fromAssetId: null, items: [{ name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: 300 }], adjustments: [] })
async function newExpense() {
  return (await (await request('/api/expenses', json('POST', expenseBody(`tx-count-e-${++seq}`)))).json<{ id: number }>()).id
}
/** 在庫の品物を 1 つ作って id を返す(準備) */
async function newStock(count = 2) {
  return (await (await request('/api/stock', json('POST', { name: `tx-count-s-${++seq}`, count }))).json<{ id: number }>()).id
}
/** ToDo を 1 つ作って id を返す(準備。通知しない) */
async function newTodo() {
  return (await (await request('/api/todos', json('POST', { title: `tx-count-t-${++seq}`, category: 'shop', dueOn: null, priority: false, notify: null }))).json<{ id: number }>()).id
}
/** 商品カテゴリを 1 つ作って id を返す(準備。変動費) */
async function newItemCategory() {
  return (await (await request('/api/item-categories', json('POST', { name: `tx-count-c-${++seq}`, kind: 'variable' }))).json<{ id: number }>()).id
}
/** 明細データ 1 つ(未登録の支出に紐づく)と、額の違う人の支出を作る(準備。日付は先月) */
async function rowAndExpense() {
  const now = new Date(Date.now() + 9 * 3600_000)
  const month = now.toISOString().slice(0, 7)
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
  const amount = 700 + (++seq % 200)
  const form = new FormData()
  form.set('file', new File([statementCsv([{ date: `${prev}-08`, shop: `S${seq}`, amount }], month)], 'tx.csv'))
  await request('/api/statements', { method: 'POST', headers: auth(), body: form })
  const [row] = (await statementRowsInDb()).filter((r) => r.amount === amount)
  assert(row)
  const body = { clientRequestId: `tx-count-e-${++seq}`, receiptId: null, occurredOn: `${prev}-08`, storeName: '店', paymentMethod: 'rakuten_card', fromAssetId: null, items: [{ name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: amount + 1 }], adjustments: [] }
  const expense = (await (await request('/api/expenses', json('POST', body))).json<{ id: number }>()).id
  return { row, expense }
}
const RECURRING = { name: '家賃', itemCategoryId: 4, amount: 50000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 20, nextOn: '2030-01-20' }
const SUBSCRIPTION = { endpoint: 'https://push.example.com/tx-count', keys: { p256dh: 'p', auth: 'a' } }

/** status = 数える要求の応答の状態(既定は 2xx。準備の要らない 404 の道でも本体の tx は 1 回) */
type Expected = { body: 0 | 1; call: () => Promise<Response>; status?: number } | 'R3' | 'まだ'
const EXPECTED: Record<ContractKey, Expected> = {
  'GET /api/me': { body: 0, call: () => get('/api/me') },
  // MCP の外の口は本体が DB に触れない(0。道具の一覧)。中の道具は呼ぶ API を中から呼ぶので、その API のキーで数える
  'POST /api/mcp': {
    body: 0,
    call: () =>
      counted('/api/mcp', {
        method: 'POST',
        headers: { ...auth(), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
  },
  'GET /api/home': { body: 1, call: () => get('/api/home?month=2026-11') },
  'POST /api/account/balance': { body: 1, call: () => send('POST', '/api/account/balance', { amount: 100000 }) },
  'GET /api/expense-form': { body: 1, call: () => get('/api/expense-form') },
  'GET /api/expenses': { body: 1, call: () => get('/api/expenses?month=2026-11') },
  'GET /api/expenses/:id': { body: 1, call: async () => get(`/api/expenses/${await newExpense()}`) },
  'POST /api/expenses': { body: 1, call: () => send('POST', '/api/expenses', expenseBody(`tx-count-e-${++seq}`)) },
  'PUT /api/expenses/:id': {
    body: 1,
    call: async () => {
      const id = await newExpense()
      const { updatedAt } = await (await request(`/api/expenses/${id}`, { headers: auth() })).json<{ updatedAt: string }>()
      const { clientRequestId: _key, receiptId: _receipt, ...content } = expenseBody('')
      const items = content.items.map((i) => ({ ...i, stockItemId: null, stockQuantity: null }))
      return send('PUT', `/api/expenses/${id}`, { ...content, items, storeName: '直した店', baseUpdatedAt: updatedAt })
    },
  },
  'PATCH /api/expenses/:id/items/:position': {
    body: 1,
    call: async () => {
      const id = await newExpense()
      const { updatedAt } = await (await request(`/api/expenses/${id}`, { headers: auth() })).json<{ updatedAt: string }>()
      return send('PATCH', `/api/expenses/${id}/items/1`, { itemCategoryId: 2, baseUpdatedAt: updatedAt })
    },
  },
  'DELETE /api/expenses/:id': {
    body: 1,
    call: async () => {
      const id = await newExpense()
      const { updatedAt } = await (await request(`/api/expenses/${id}`, { headers: auth() })).json<{ updatedAt: string }>()
      return send('DELETE', `/api/expenses/${id}?baseUpdatedAt=${encodeURIComponent(updatedAt)}`)
    },
  },
  'GET /api/payment-methods': { body: 1, call: () => get('/api/payment-methods') },
  'GET /api/item-categories': { body: 1, call: () => get('/api/item-categories') },
  'POST /api/item-categories': { body: 1, call: () => send('POST', '/api/item-categories', { name: `tx-count-c-${++seq}`, kind: 'variable' }) },
  'PUT /api/item-categories/order': {
    body: 1,
    call: async () => {
      const { itemCategories } = await (await request('/api/item-categories', { headers: auth() })).json<{ itemCategories: { id: number }[] }>()
      return send('PUT', '/api/item-categories/order', { ids: itemCategories.map((c) => c.id) })
    },
  },
  'PATCH /api/item-categories/:id': { body: 1, call: async () => send('PATCH', `/api/item-categories/${await newItemCategory()}`, { name: `tx-count-c-${++seq}` }) },
  'GET /api/prefs': { body: 1, call: () => get('/api/prefs?month=2026-11') },
  'PUT /api/budgets': { body: 1, call: async () => send('PUT', '/api/budgets', { itemCategoryId: await newItemCategory(), fromMonth: '2026-11', amount: 1000 }) },
  'GET /api/summary': { body: 1, call: () => get('/api/summary?month=2026-11') },
  'GET /api/summary/totals': { body: 1, call: () => get('/api/summary/totals') },
  'GET /api/summary/trend': { body: 1, call: () => get('/api/summary/trend?from=2026-01&to=2026-11') },
  'GET /api/stock': { body: 1, call: () => get('/api/stock') },
  'POST /api/stock': { body: 1, call: () => send('POST', '/api/stock', { name: `tx-count-s-${++seq}`, count: 1 }) },
  'PATCH /api/stock/:id': { body: 1, call: async () => send('PATCH', `/api/stock/${await newStock()}`, { notifyDays: 3 }) },
  'POST /api/stock/:id/use': { body: 1, call: async () => send('POST', `/api/stock/${await newStock()}/use`) },
  'POST /api/stock/:id/count': { body: 1, call: async () => send('POST', `/api/stock/${await newStock()}/count`, { count: 5 }) },
  'DELETE /api/stock/:id/moves/:moveId': {
    body: 1,
    call: async () => {
      const id = await newStock()
      const { moveId } = await (await request(`/api/stock/${id}/use`, json('POST', {}))).json<{ moveId: number }>()
      return send('DELETE', `/api/stock/${id}/moves/${moveId}`)
    },
  },
  'GET /api/push/key': { body: 0, call: () => get('/api/push/key') },
  'PUT /api/push/subscriptions': { body: 1, call: () => send('PUT', '/api/push/subscriptions', SUBSCRIPTION) },
  'DELETE /api/push/subscriptions': { body: 1, call: () => send('DELETE', '/api/push/subscriptions', { endpoint: SUBSCRIPTION.endpoint }) },
  'GET /api/recurring': { body: 1, call: () => get('/api/recurring') },
  'POST /api/recurring': { body: 1, call: () => send('POST', '/api/recurring', { ...RECURRING, clientRequestId: `tx-count-${++seq}` }) },
  'PUT /api/recurring/:id': {
    body: 1,
    call: async () => {
      const { id, updatedAt } = await newRecurring()
      return send('PUT', `/api/recurring/${id}`, { ...RECURRING, amount: 1, baseUpdatedAt: updatedAt })
    },
  },
  'DELETE /api/recurring/:id': { body: 1, call: async () => send('DELETE', `/api/recurring/${(await newRecurring()).id}`) },
  'GET /api/contributions': { body: 1, call: () => get('/api/contributions') },
  'GET /api/celebration/photo': { body: 0, call: () => get('/api/celebration/photo'), status: 404 },
  'PUT /api/contributions/:userId': { body: 1, call: async () => send('PUT', `/api/contributions/${(await myContribution()).id}`, { fromMonth: '2026-12', contribution: 1000 }) },
  'PUT /api/contributions/wedding-fund': { body: 1, call: () => send('PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-11', amount: 1000 }) },
  'PUT /api/contributions/emergency-fund': { body: 1, call: () => send('PUT', '/api/contributions/emergency-fund', { amount: 1000 }) },
  'POST /api/contributions/:userId/payments': {
    body: 1,
    call: async () => {
      const { id, next } = await myContribution()
      assert(next)
      return send('POST', `/api/contributions/${id}/payments`, { month: next.month, paid: 1000 })
    },
  },
  'DELETE /api/contributions/:userId/payments/:month': {
    body: 1,
    call: async () => {
      const { id, next } = await myContribution()
      assert(next)
      await request(`/api/contributions/${id}/payments`, json('POST', { month: next.month, paid: 1000 }))
      const [last] = (await myContribution()).payments
      assert(last)
      return send('DELETE', `/api/contributions/${id}/payments/${last.month}?createdAt=${encodeURIComponent(last.createdAt)}`)
    },
  },
  'GET /api/review': { body: 1, call: () => get('/api/review') },
  'GET /api/review/search': { body: 1, call: async () => get(`/api/review/search?expense=${await newExpense()}`) },
  'POST /api/review/link': {
    body: 1,
    call: async () => {
      const { row, expense } = await rowAndExpense()
      return send('POST', '/api/review/link', { statementRowId: row.id, expenseId: expense })
    },
  },
  'POST /api/review/reject': {
    body: 1,
    call: async () => {
      const { row, expense } = await rowAndExpense()
      return send('POST', '/api/review/reject', { statementRowId: row.id, expenseId: expense })
    },
  },
  'POST /api/review/none': {
    body: 1,
    call: async () => {
      const { row } = await rowAndExpense()
      // 未登録の支出に紐づいた行は自由でない(409 not_free)。断りの道も本体の tx は 1 回
      return send('POST', '/api/review/none', { statementRowId: row.id })
    },
    status: 409,
  },
  'POST /api/review/ack-no-statement': { body: 1, call: async () => send('POST', '/api/review/ack-no-statement', { expenseId: await newExpense() }) },
  // 明細データの無い支出は差が無い(409 no_diff)。断りの道も本体の tx は 1 回
  'POST /api/review/ack-diff': { body: 1, call: async () => send('POST', '/api/review/ack-diff', { expenseId: await newExpense() }), status: 409 },
  'POST /api/receipts': 'R3',
  'GET /api/receipts': { body: 1, call: () => get('/api/receipts') },
  'GET /api/receipts/:id': { body: 1, call: () => get('/api/receipts/999999'), status: 404 },
  'GET /api/receipts/:id/images/:position': { body: 1, call: () => get('/api/receipts/999999/images/1'), status: 404 },
  'POST /api/receipts/:id/read': 'R3',
  // 消すのは tx 1 回(画像の置き場の画像を消すのを待つのは tx の後)
  'DELETE /api/receipts/:id': { body: 1, call: async () => send('DELETE', `/api/receipts/${await uploadReceipt(token, `tx-count-r-${++seq}`)}`) },
  'POST /api/statements': {
    body: 1,
    call: () => {
      const form = new FormData()
      form.set('file', new File([statementCsv([{ date: '2026-10-08', shop: `T${++seq}`, amount: 1000 + seq }], '2026-11')], 'tx.csv'))
      return counted('/api/statements', { method: 'POST', headers: auth(), body: form })
    },
  },
  'GET /api/statements': { body: 1, call: () => get('/api/statements') },
  // 足した後に DO が時刻の来た通知を送る(tx → 送る → tx = R3。worker/household-store.ts の #afterTodosWrite)
  'GET /api/live': { body: 0, call: () => counted('/api/live', { headers: { ...auth(), upgrade: 'websocket' } }) },
  'POST /api/todos': 'R3',
  'PATCH /api/todos/:id': { body: 1, call: async () => send('PATCH', `/api/todos/${await newTodo()}`, { title: '直した', category: 'chore', dueOn: '2026-12-10', priority: true }) },
  'PUT /api/todos/:id/done': { body: 1, call: async () => send('PUT', `/api/todos/${await newTodo()}/done`, { done: true }) },
  'DELETE /api/todos/:id': { body: 1, call: async () => send('DELETE', `/api/todos/${await newTodo()}`) },
}

beforeAll(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
})

describe('要求ごとの本体の tx の回数(基盤 §9.2 の確かめ方 1)', () => {
  for (const [key, expected] of Object.entries(EXPECTED) as [ContractKey, Expected][]) {
    if (typeof expected === 'string') continue
    it(`${key} は本体の tx が ${expected.body} 回`, async () => {
      measured = []
      const res = await expected.call()
      if (expected.status === undefined) expect(res.status).toBeLessThan(300)
      else expect(res.status).toBe(expected.status)
      expect(measured).toEqual([expected.body])
    })
  }
  it('まだ 1 回の形に移していない API は無い(S2.5c の API の分の完了。R3 の 3 つと毎日の判定は別に移す)', () => {
    expect(Object.values(EXPECTED).filter((e) => e === 'まだ')).toEqual([])
  })
})

// 表 VR のうち、本体の tx が 1 回になって「起きない」にした行(基盤 §9.2 の表 VR の守りの切り分け)。止めるもの = 上の回数の検査と R1 の型
describe('起きない表 VR・表 U・表 EH の行(本体の tx が 1 回)', () => {
  const once = (key: ContractKey) => expect(EXPECTED[key]).toMatchObject({ body: 1 })
  it('VR4 VR5 支出を消す口が読んでから書くまでに、ほかの要求が直す・消すことは起きない(表 EH の EH2・EH3 も)', () => once('DELETE /api/expenses/:id'))
  it('VR10 VR11 商品カテゴリだけ直す口が読んでから書くまでに、ほかの要求が直す・消すことは起きない(表 EH の EH8・EH9 も)', () => once('PATCH /api/expenses/:id/items/:position'))
  it('EH5 EH6 支出を直す口が読んでから書くまでに、ほかの要求が直す・消すことは起きない', () => once('PUT /api/expenses/:id'))
  it('VR15 繰り返し入力を直す口が読んでから書くまでに、ほかの要求が直す・止めることは起きない', () => once('PUT /api/recurring/:id'))
  it('VR27 予算の口が商品カテゴリを読んでから書くまでに、やめる・種類を変えることは起きない', () => once('PUT /api/budgets'))
  it('VR17 紐づける口が明細データを読んでから書くまでに、紐づけ先が変わることは起きない', () => once('POST /api/review/link'))
  it('VR18 紐づける口が支出を読んでから書くまでに、支出が消されることは起きない', () => once('POST /api/review/link'))
  it('VR20 別の買い物・どれでもないの口が読んでから書くまでに、支出が消されることは起きない', () => {
    once('POST /api/review/reject')
    once('POST /api/review/none')
  })
  it('U10 入れ直しの書く文が 0 行になった後、読み直すまでに品物が戻されることは起きない(表 U)', () => once('POST /api/stock/:id/count'))
})

// Cron が呼ぶ毎日の判定の繰り返し入力(基盤 §9.2 の確かめ方 1。在庫の通知は R3 で数えない)
describe('毎日の判定の繰り返し入力の tx の回数', () => {
  it('VR21 VR22 VR23 期日を読む tx の後、登録 1 つを作るのは tx 1 回(突き合わせを含む)。自動の紐づけが読んだ後の変化で断られることは起きない', async () => {
    await seedRecurring({ day: 27, nextOn: '2026-10-27', key: `tx-count-q-${++seq}` })
    const before = txStartedForTest()
    const out = await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, new Date('2026-10-27T00:00:00Z')))
    expect(out).toEqual({ created: 1, skipped: 0, failed: 0 })
    expect(txStartedForTest() - before).toBe(2)
  })
})
