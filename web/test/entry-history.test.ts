// 表 EH: 消した・直した支出の前の内容を残す(データと照合 §1.21)。読む API は無い(戻すのは手順)ので、残った行は test/db.ts で読む。
// 書く時の割り込み(EH2・EH5・EH8・EH10)はテストの間だけ置くトリガーで起こす(withInterrupt。表 VR のテストと同じ)。
// 書く時にもう無い(EH3・EH6・EH9)は、口では読んでから書くまでの間に消せないので、DB のレイヤーの文を書く時の状態で流す(表 VR の VR5 と同じ)
import { beforeEach, describe, expect, it } from 'vitest'
import { claimVersionOf, deleteExpense } from '../worker/db/entries'
import { insertHistory } from '../worker/db/entry_history'
import { VIA_HEADER } from '../worker/http/via'
import { accessToken, deletePathOf, request, serveTestCerts, statementCsv, versionOf } from './helpers'
import { addUser, clearTables, entryHistoryRows, extraSettlementIds, runWrites, seedExtraSettlement, statementRowsInDb, withInterrupt } from './db'

let token: string
let alice: number
let rpcId = 0

const now = new Date(Date.now() + 9 * 3600_000)
const thisMonth = now.toISOString().slice(0, 7)
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
const day = (d: number) => `${prev.toISOString().slice(0, 7)}-${String(d).padStart(2, '0')}`
const AT = '2026-11-26T00:00:00Z'

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  alice = (await (await request('/api/me', { headers: auth() })).json<{ id: number }>()).id
  await clearTables('entry_history', 'match_rejections', 'entries', 'statement_rows', 'statement_imports')
})

const auth = (extra: Record<string, string> = {}) => ({ 'cf-access-jwt-assertion': token, ...extra })
const json = (method: string, body?: unknown, extra: Record<string, string> = {}) => ({
  method,
  headers: { ...auth(extra), 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
})

/** 支出の中身(商品 2 つ・値引き 1 つ。額 450)。household_other は明細データの相手にならない(自動で紐づかない) */
const content = (storeName: string, over: Record<string, unknown> = {}) => ({
  occurredOn: day(5),
  storeName,
  paymentMethod: 'household_other',
  fromAssetId: null,
  items: [
    { name: '牛乳', itemCategoryId: 1, taxRate: 8, baseAmount: 200, stockItemId: null, stockQuantity: null },
    { name: 'パン', itemCategoryId: 1, taxRate: 8, baseAmount: 300, stockItemId: null, stockQuantity: null },
  ],
  adjustments: [{ kind: 'discount', amount: -50, taxRate: 8 }],
  ...over,
})

async function save(storeName = 'スーパー', over: Record<string, unknown> = {}) {
  const res = await request('/api/expenses', json('POST', { clientRequestId: crypto.randomUUID(), receiptId: null, ...content(storeName, over) }))
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}
const put = async (id: number, storeName: string) => request(`/api/expenses/${id}`, json('PUT', { ...content(storeName), baseUpdatedAt: await versionOf(id, token) }))
const patch = async (id: number, itemCategoryId: number) =>
  request(`/api/expenses/${id}/items/1`, json('PATCH', { itemCategoryId, baseUpdatedAt: await versionOf(id, token) }))
const del = async (id: number, extra: Record<string, string> = {}) => request(await deletePathOf(id, token), json('DELETE', undefined, extra))
const screenBy = () => ({ via: 'screen' as const, doneBy: alice })

/** 楽天カードの明細を 1 行取り込む(未登録の支出ができる) */
async function importRow(amount: number) {
  const form = new FormData()
  form.set('file', new File([statementCsv([{ date: day(5), amount }], thisMonth)], 'enavi.csv', { type: 'text/csv' }))
  const imported = await request('/api/statements', { method: 'POST', headers: auth(), body: form })
  expect(imported.status, await imported.clone().text()).toBe(201)
  const [sr] = await statementRowsInDb()
  return sr!
}

async function callTool(name: string, args: Record<string, unknown>) {
  const res = await request('/api/mcp', {
    method: 'POST',
    headers: { ...auth(), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
  })
  expect(res.status).toBe(200)
  const body = await res.json<{ result: { content: { text: string }[] } }>()
  return (JSON.parse(body.result.content[0]!.text) as { status: number }).status
}

/** 書く時にバージョンを進められない(読んだ後にほかが直した)割り込み */
const BUMPED = 'BEFORE UPDATE OF updated_at ON entries WHEN NEW.updated_at IS NOT NULL BEGIN SELECT RAISE(IGNORE); END'

describe('表 EH: 消す', () => {
  it('EH1 読んだバージョンのまま消す(画面)→ 消す前の内容を delete・screen の行に残す。残した内容で同じ API から入れ直せる', async () => {
    const id = await save()
    const before = await (await request(`/api/expenses/${id}`, { headers: auth() })).json<{ total: number; updatedAt: string }>()
    expect((await del(id)).status).toBe(204)
    const [row, ...rest] = await entryHistoryRows()
    expect(rest).toEqual([])
    expect(row).toMatchObject({ entry_id: id, action: 'delete', via: 'screen', done_by: alice })
    expect(row!.snapshot).toMatchObject({
      id,
      origin: 'person',
      feeRowId: null,
      storeName: 'スーパー',
      occurredOn: day(5),
      paymentMethod: 'household_other',
      registeredBy: alice,
      updatedAt: before.updatedAt,
      adjustments: [{ kind: 'discount', amount: -50, taxRate: 8 }],
      statementRowIds: [],
    })
    // 商品の配列の順は保証しないので、戻す手順(本番の手順「消した・直した支出を戻す」)と同じく position の順に並べる
    const items = (row!.snapshot.items as { position: number; name: string; itemCategoryId: number; baseAmount: number; amount: number }[]).toSorted(
      (a, b) => a.position - b.position,
    )
    expect(items.map((i) => [i.position, i.name, i.itemCategoryId, i.baseAmount])).toEqual([
      [1, '牛乳', 1, 200],
      [2, 'パン', 1, 300],
    ])
    const s = row!.snapshot as { occurredOn: string; storeName: string; paymentMethod: string; fromAssetId: number | null; adjustments: unknown[] }
    const restored = await request(
      '/api/expenses',
      json('POST', {
        clientRequestId: crypto.randomUUID(),
        receiptId: null,
        occurredOn: s.occurredOn,
        storeName: s.storeName,
        paymentMethod: s.paymentMethod,
        fromAssetId: s.fromAssetId,
        items: items.map(({ position: _p, amount: _a, ...rest }) => rest),
        adjustments: s.adjustments,
      }),
    )
    expect(restored.status).toBe(201)
    const again = await (await request(`/api/expenses/${(await restored.json<{ id: number }>()).id}`, { headers: auth() })).json<{ total: number }>()
    expect(again.total).toBe(before.total)
  })
  it('EH2 読んだ後にほかが直した(書く時に消せない)→ 409 changed で残さない', async () => {
    const id = await save()
    const path = await deletePathOf(id, token)
    const res = await withInterrupt('BEFORE DELETE ON entries BEGIN SELECT RAISE(IGNORE); END', () => request(path, json('DELETE')))
    expect(res.status).toBe(409)
    expect(await entryHistoryRows()).toEqual([])
  })
  it('EH3 書く時にもう無い(ほかの端末が先に消した)→ 0 行で通り、先に消した操作の 1 行だけ残る', async () => {
    const id = await save()
    const opened = await versionOf(id, token)
    expect((await del(id)).status).toBe(204)
    await runWrites(insertHistory(id, opened, 'delete', screenBy(), AT), ...deleteExpense(id, opened))
    expect((await entryHistoryRows()).map((r) => r.action)).toEqual(['delete'])
  })
})

describe('表 EH: 直す', () => {
  it('EH4 読んだバージョンのまま直す(画面)→ 直す前の内容を update・screen の行に残す', async () => {
    const id = await save('前の店')
    expect((await put(id, '後の店')).status).toBe(200)
    const rows = await entryHistoryRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ entry_id: id, action: 'update', via: 'screen', done_by: alice, snapshot: { storeName: '前の店' } })
  })
  it('EH5 読んだ後にほかが直した(送ったバージョンが古い・書く時にバージョンを進められない)→ 409 changed で残さない', async () => {
    const id = await save()
    expect((await request(`/api/expenses/${id}`, json('PUT', { ...content('後'), baseUpdatedAt: '2000-01-01T00:00:00Z' }))).status).toBe(409)
    const body = { ...content('後'), baseUpdatedAt: await versionOf(id, token) }
    expect((await withInterrupt(BUMPED, () => request(`/api/expenses/${id}`, json('PUT', body)))).status).toBe(409)
    expect(await entryHistoryRows()).toEqual([])
  })
  it('EH6 書く時にもう無い(ほかの端末が先に消した)→ 残す文は 0 行(口は表 VR のとおり 404)', async () => {
    const id = await save()
    const opened = await versionOf(id, token)
    expect((await del(id)).status).toBe(204)
    await runWrites(insertHistory(id, opened, 'update', screenBy(), AT))
    expect((await entryHistoryRows()).map((r) => r.action)).toEqual(['delete'])
  })
})

describe('表 EH: 商品カテゴリだけ直す', () => {
  it('EH7 読んだバージョンのまま直す(画面)→ 直す前の内容を set_item_category・screen の行に残す', async () => {
    const id = await save()
    expect((await patch(id, 2)).status).toBe(200)
    const [row] = await entryHistoryRows()
    expect(row).toMatchObject({ entry_id: id, action: 'set_item_category', via: 'screen', done_by: alice })
    expect((row!.snapshot.items as { itemCategoryId: number }[]).map((i) => i.itemCategoryId)).toEqual([1, 1])
  })
  it('EH7 明細データから作った支出の商品カテゴリを直しても残す', async () => {
    const sr = await importRow(900)
    expect((await patch(sr.expense_id!, 2)).status).toBe(200)
    expect((await entryHistoryRows())[0]).toMatchObject({ entry_id: sr.expense_id, action: 'set_item_category', snapshot: { origin: 'statement_purchase' } })
  })
  it('EH8 書く時にバージョンを進められない(読んだ後にほかが直した)→ 409 changed で残さない', async () => {
    const id = await save()
    const body = { itemCategoryId: 2, baseUpdatedAt: await versionOf(id, token) }
    expect((await withInterrupt(BUMPED, () => request(`/api/expenses/${id}/items/1`, json('PATCH', body)))).status).toBe(409)
    expect(await entryHistoryRows()).toEqual([])
  })
  it('EH9 書く時にもう無い(ほかの端末が先に消した)→ 残す文は 0 行', async () => {
    const id = await save()
    const opened = await versionOf(id, token)
    expect((await del(id)).status).toBe(204)
    await runWrites(insertHistory(id, opened, 'set_item_category', screenBy(), AT), ...claimVersionOf(id, opened, AT))
    expect((await entryHistoryRows()).map((r) => r.action)).toEqual(['delete'])
  })
})

describe('表 EH: batch のほかの文が断られる', () => {
  it('EH10 支出は読んだバージョンのままでも、同じ batch の後の文が断られた → batch ごと戻り、直さず残さない', async () => {
    const id = await save('前の店')
    const body = { ...content('後の店'), baseUpdatedAt: await versionOf(id, token) }
    const res = await withInterrupt("BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT, 'NOT NULL constraint failed: items.entry_id'); END", () =>
      request(`/api/expenses/${id}`, json('PUT', body)),
    )
    expect(res.status).toBe(409)
    expect(await entryHistoryRows()).toEqual([])
    expect((await (await request(`/api/expenses/${id}`, { headers: auth() })).json<{ storeName: string }>()).storeName).toBe('前の店')
  })
})

describe('表 EH: 入口', () => {
  it('EH11 外の AI(MCP)の消す・直す・商品カテゴリだけ直す → via = mcp', async () => {
    const a = await save()
    expect(await callTool('update_expense', { id: a, ...content('AI が直した'), baseUpdatedAt: await versionOf(a, token) })).toBe(200)
    expect(await callTool('set_item_category', { id: a, position: 1, itemCategoryId: 2, baseUpdatedAt: await versionOf(a, token) })).toBe(200)
    expect(await callTool('delete_expense', { id: a, baseUpdatedAt: await versionOf(a, token) })).toBe(204)
    expect((await entryHistoryRows()).map((r) => [r.action, r.via, r.done_by])).toEqual([
      ['update', 'mcp', alice],
      ['set_item_category', 'mcp', alice],
      ['delete', 'mcp', alice],
    ])
  })
  it('EH12 入口のヘッダーは呼ぶ側の申告: mcp 以外の値は screen、mcp なら mcp。した人はどちらもログインした人', async () => {
    const a = await save()
    const b = await save()
    expect((await del(a, { [VIA_HEADER]: 'admin' })).status).toBe(204)
    expect((await del(b, { [VIA_HEADER]: 'mcp' })).status).toBe(204)
    expect((await entryHistoryRows()).map((r) => [r.entry_id, r.via, r.done_by])).toEqual([
      [a, 'screen', alice],
      [b, 'mcp', alice],
    ])
  })
})

describe('表 EH: まとめる(未登録の支出を消す)', () => {
  it('EH13 人が明細データを人の支出に紐づける → 未登録の支出を消す前の内容を delete・screen・その人の行に残す', async () => {
    const sr = await importRow(450)
    const unregistered = sr.expense_id!
    const id = await save()
    expect((await request('/api/review/link', json('POST', { statementRowId: sr.id, expenseId: id }))).status).toBe(200)
    const rows = await entryHistoryRows()
    expect(rows.map((r) => [r.entry_id, r.action, r.via, r.done_by])).toEqual([[unregistered, 'delete', 'screen', alice]])
    expect(rows[0]!.snapshot).toMatchObject({ origin: 'statement_purchase', statementRowIds: [] })
    // 人の支出を消すと、紐づいていた明細データの id を残す
    expect((await del(id)).status).toBe(204)
    expect((await entryHistoryRows())[1]).toMatchObject({ entry_id: id, action: 'delete', snapshot: { statementRowIds: [sr.id] } })
  })
  it('EH14 自動の突き合わせが明細データを人の支出に紐づける → 未登録の支出を消す前の内容を delete・system・人なしの行に残す', async () => {
    const sr = await importRow(450)
    const unregistered = sr.expense_id!
    await save('カードの店', { paymentMethod: 'rakuten_card' })
    expect((await statementRowsInDb())[0]!.expense_id).not.toBe(unregistered)
    expect((await entryHistoryRows()).map((r) => [r.entry_id, r.action, r.via, r.done_by])).toEqual([[unregistered, 'delete', 'system', null]])
  })
  it('精算済みの印の引き継ぎ(§1.25): 人が明細データを紐づけて未登録の支出が人の支出に置き換わると、精算済みの印も人の支出に移る', async () => {
    const sr1 = await importRow(450)
    await seedExtraSettlement(sr1.expense_id!, day(5))
    const id = await save()
    expect((await request('/api/review/link', json('POST', { statementRowId: sr1.id, expenseId: id }))).status).toBe(200)
    expect(await extraSettlementIds()).toEqual([id])
  })
  it('精算済みの印の引き継ぎ(§1.25): 自動の突き合わせで未登録の支出が人の支出に置き換わると、精算済みの印も人の支出に移る', async () => {
    const sr2 = await importRow(450)
    await seedExtraSettlement(sr2.expense_id!, day(5))
    await save('カードの店', { paymentMethod: 'rakuten_card' })
    const linked = (await statementRowsInDb())[0]!.expense_id!
    expect(linked).not.toBe(sr2.expense_id)
    expect(await extraSettlementIds()).toEqual([linked])
  })
})
