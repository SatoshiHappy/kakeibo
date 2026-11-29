// 要求ごとの本体の tx の回数(基盤 §9.2 の確かめ方 1。S2.5c): 契約のキーごとに期待の値を並べ、本体の DB の仕事が tx 1 回(か 0 回)であることを確かめる。
// 'R3' = 外を待つ API(tx → 待つ → tx。数えない)、'まだ' = 1 回の形に移していない API(移したら数と呼び方を書く。'まだ' が 0 件で S2.5c の完了)。
// 入口(worker/auth.ts の storeEntry)が users を引く tx はちょうど 1 回で、本体の数から除く
import { beforeAll, describe, expect, it } from 'vitest'
import type { ContractKey } from '../shared/contracts'
import { txStartedForTest } from '../worker/db/run'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser } from './db'

/** 入口が users を引く tx の数(画面の API は users を書かない = 基盤 §9.2) */
const ENTRY_TX = 1
let token: string
const get = (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })

type Expected = { body: 0 | 1; call: () => Promise<Response> } | 'R3' | 'まだ'
const EXPECTED: Record<ContractKey, Expected> = {
  'GET /api/me': { body: 0, call: () => get('/api/me') },
  'POST /api/mcp': 'まだ', // MCP の外の口は本体が DB に触れない(0)。中のツールは呼ぶ API と同じに数える
  'GET /api/home': 'まだ',
  'POST /api/account/balance': 'まだ',
  'GET /api/expense-form': { body: 1, call: () => get('/api/expense-form') },
  'GET /api/expenses': { body: 1, call: () => get('/api/expenses?month=2026-11') },
  'GET /api/expenses/:id': 'まだ',
  'POST /api/expenses': 'まだ',
  'PUT /api/expenses/:id': 'まだ',
  'PATCH /api/expenses/:id/items/:position': 'まだ',
  'DELETE /api/expenses/:id': 'まだ',
  'GET /api/payment-methods': { body: 1, call: () => get('/api/payment-methods') },
  'GET /api/item-categories': { body: 1, call: () => get('/api/item-categories') },
  'POST /api/item-categories': 'まだ',
  'PUT /api/item-categories/order': 'まだ',
  'PATCH /api/item-categories/:id': 'まだ',
  'GET /api/prefs': { body: 1, call: () => get('/api/prefs?month=2026-11') },
  'PUT /api/budgets': 'まだ',
  'GET /api/summary': { body: 1, call: () => get('/api/summary?month=2026-11') },
  'GET /api/summary/totals': 'まだ',
  'GET /api/summary/trend': 'まだ',
  'GET /api/stock': 'まだ',
  'POST /api/stock': 'まだ',
  'PATCH /api/stock/:id': 'まだ',
  'POST /api/stock/:id/use': 'まだ',
  'POST /api/stock/:id/count': 'まだ',
  'DELETE /api/stock/:id/moves/:moveId': 'まだ',
  'GET /api/push/key': { body: 0, call: () => get('/api/push/key') },
  'PUT /api/push/subscriptions': 'まだ',
  'DELETE /api/push/subscriptions': 'まだ',
  'GET /api/recurring': { body: 1, call: () => get('/api/recurring') },
  'POST /api/recurring': 'まだ',
  'PUT /api/recurring/:id': 'まだ',
  'DELETE /api/recurring/:id': 'まだ',
  'GET /api/contributions': 'まだ',
  'PUT /api/contributions/:userId': 'まだ',
  'PUT /api/contributions/wedding-fund': 'まだ',
  'PUT /api/contributions/emergency-fund': 'まだ',
  'POST /api/contributions/:userId/payments': 'まだ',
  'DELETE /api/contributions/:userId/payments/:month': 'まだ',
  'GET /api/review': 'まだ',
  'GET /api/review/search': 'まだ',
  'POST /api/review/link': 'まだ',
  'POST /api/review/reject': 'まだ',
  'POST /api/review/none': 'まだ',
  'POST /api/review/ack-no-statement': 'まだ',
  'POST /api/review/ack-diff': 'まだ',
  'POST /api/receipts': 'R3',
  'GET /api/receipts': { body: 1, call: () => get('/api/receipts') },
  'GET /api/receipts/:id': 'まだ',
  'GET /api/receipts/:id/images/:position': 'まだ',
  'POST /api/receipts/:id/read': 'R3',
  'DELETE /api/receipts/:id': 'R3',
  'POST /api/statements': 'まだ',
  'GET /api/statements': { body: 1, call: () => get('/api/statements') },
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
      const before = txStartedForTest()
      const res = await expected.call()
      expect(res.status).toBeLessThan(300)
      expect(txStartedForTest() - before - ENTRY_TX).toBe(expected.body)
    })
  }
  it('まだ 1 回の形に移していない API の数(移すたびに減らす。0 で S2.5c の完了)', () => {
    expect(Object.values(EXPECTED).filter((e) => e === 'まだ').length).toBe(41)
  })
})
