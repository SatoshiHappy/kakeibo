// 一覧の画面の口(データと照合 §4.8)
import { beforeEach, describe, expect, it } from 'vitest'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, clearTables } from './db'

let token: string
let seq = 0
const headers = () => ({ 'cf-access-jwt-assertion': token, 'content-type': 'application/json' })

type List = {
  expenses: { id: number; occurredOn: string; itemCategoryIds: number[]; statementRowCount: number; diff: number | null }[]
  itemCategories: { id: number; name: string; kind: string; systemRole: string | null }[]
  paymentMethods: { code: string; label: string; statementExpected: boolean }[]
}

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'receipts')
})

async function expense(occurredOn: string, itemCategoryIds: number[]) {
  const res = await request('/api/expenses', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      clientRequestId: `l-${++seq}`,
      receiptId: null,
      occurredOn,
      storeName: 's',
      paymentMethod: 'household_other', fromAssetId: null,
      items: itemCategoryIds.map((itemCategoryId) => ({ name: 'x', itemCategoryId, taxRate: null, baseAmount: 100 })),
      adjustments: [],
    }),
  })
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}

describe('一覧の口', () => {
  it('その月の支出に、商品の順で重なりを除いた商品カテゴリの id を添える。商品カテゴリと決済方法の一覧も返す', async () => {
    const a = await expense('2026-11-03', [3, 1, 3, 19])
    await expense('2026-10-31', [1])
    const list = await (await request('/api/expenses?month=2026-11', { headers: headers() })).json<List>()
    expect(list.expenses.map((e) => [e.id, e.itemCategoryIds])).toEqual([[a, [3, 1, 19]]])
    expect(list.expenses[0]).toMatchObject({ statementRowCount: 0, diff: null })
    expect(list.itemCategories.find((c) => c.id === 19)).toMatchObject({ name: '未分類', systemRole: 'uncategorized' })
    expect(list.itemCategories.find((c) => c.id === 4)).toMatchObject({ kind: 'fixed' })
    expect(list.paymentMethods.filter((p) => p.statementExpected).map((p) => p.code)).toEqual(['rakuten_card', 'credit'])
  })
})
