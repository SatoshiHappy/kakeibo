// 確かめる一覧(表 L)と表 A-2・表 A-3、一覧での人の操作
import { assert, beforeEach, describe, expect, it } from 'vitest'
import { accessToken, request, serveTestCerts, statementCsv, versionOf } from './helpers'
import { addUser, clearTables, expenseRows, statementRowsInDb } from './db'

let token: string
let seq = 0
const now = new Date(Date.now() + 9 * 3600_000)
const thisMonth = now.toISOString().slice(0, 7)
const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
const day = (d: number) => `${prevMonth}-${String(d).padStart(2, '0')}`

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports')
})

const send = (path: string, method: string, body?: unknown) =>
  request(path, {
    method,
    headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

async function importCsv(lines: { date: string; amount: number; shop?: string }[]) {
  const text = statementCsv(lines.map((l) => ({ ...l, shop: l.shop ?? 'S' })), thisMonth)
  const form = new FormData()
  form.set('file', new File([text], 'a.csv'))
  const res = await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
  expect(res.status).toBe(201)
}

async function saveExpense(occurredOn: string, amount: number, paymentMethod = 'rakuten_card') {
  const res = await send('/api/expenses', 'POST', {
    clientRequestId: `v-${++seq}`,
    receiptId: null,
    occurredOn,
    storeName: '店',
    paymentMethod,
    items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: amount }],
    adjustments: [],
  })
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}

type Item = { type: string; statementRow?: { id: number }; expense?: { id: number }; candidates?: { id: number }[]; statementRows?: { id: number }[]; diff?: number; duplicateSuspects?: unknown[] }
const list = async () => (await (await send('/api/review', 'GET')).json<{ items: Item[] }>()).items
const statementRowIds = async () => (await statementRowsInDb()).map((r) => r.id)

describe('L1 行の候補', () => {
  it('日付がずれた候補がある行は L1 に出て、選ぶと紐づけられる', async () => {
    const p = await saveExpense(day(10), 500)
    await importCsv([{ date: day(12), amount: 500 }])
    const [l1] = await list()
    expect(l1).toMatchObject({ type: 'row_candidates', candidates: [{ id: p }] })
    assert(l1?.statementRow)
    expect((await send('/api/review/link', 'POST', { statementRowId: l1.statementRow.id, expenseId: p })).status).toBe(200)
    expect(await list()).toEqual([])
  })
  it('「どれでもない」で候補を拒否し、未登録の支出になる', async () => {
    const p = await saveExpense(day(10), 500)
    await importCsv([{ date: day(12), amount: 500 }])
    const [r] = await statementRowIds()
    expect((await send('/api/review/none', 'POST', { statementRowId: r })).status).toBe(200)
    const ch = (await statementRowsInDb()).find((c) => c.id === r)
    expect(ch!.expense_origin).toBe('statement_purchase')
    // P は「明細に無い」に出る(表 A-2 の 4 行)
    const items = await list()
    expect(items).toEqual([expect.objectContaining({ type: 'no_statement', expense: expect.objectContaining({ id: p }) })])
  })
})

describe('表 A-2(自由な支出 P の側)', () => {
  it('A-2 の 1 行: 候補に未登録の支出の行がある → L2 まとめる候補。選ぶとまとまる', async () => {
    await importCsv([{ date: day(10), amount: 800 }])
    const p = await saveExpense(day(13), 800) // 日付ずれ → 自動ではまとめない
    const [l2] = await list()
    expect(l2).toMatchObject({ type: 'merge_candidates', expense: { id: p } })
    const [mergeRow] = l2?.statementRows ?? []
    assert(mergeRow)
    await send('/api/review/link', 'POST', { statementRowId: mergeRow.id, expenseId: p })
    const origins = (await expenseRows()).map((r) => r.origin)
    expect(origins).toEqual(['person'])
  })
  it('A-2 の 3 行: 明細がまだ来ていない月は出さない', async () => {
    await saveExpense(`${thisMonth}-01`, 100)
    await importCsv([{ date: day(1), amount: 999 }])
    expect((await list()).filter((i) => i.type === 'no_statement')).toEqual([])
  })
  it('A-2 の 3 行・4 行(年の境): 請求月 1 月の明細は前の年の 12 月を覆う(12 月の支出は「明細に無い」、1 月の支出は「まだ来ていない」)', async () => {
    const dec = await saveExpense('2025-12-10', 700)
    await saveExpense('2026-01-05', 900)
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: '2025-12-20', shop: 'S', amount: 123 }], '2026-01')], 'jan.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    const noStatement = (await list()).filter((i) => i.type === 'no_statement').map((i) => i.expense!.id)
    expect(noStatement).toEqual([dec])
  })
  it('A-2 の 4 行: 期間に入る楽天カードの支出で行が無い → L3 明細に無い。A-2 の 5 行: 確認済みで消える', async () => {
    const p = await saveExpense(day(20), 100)
    await importCsv([{ date: day(1), amount: 999 }])
    expect(await list()).toContainEqual(expect.objectContaining({ type: 'no_statement', expense: expect.objectContaining({ id: p }) }))
    expect((await send('/api/review/ack-no-statement', 'POST', { expenseId: p })).status).toBe(200)
    expect((await list()).filter((i) => i.type === 'no_statement')).toEqual([])
  })
  it('A-2 の 5 行の口: 確認済みにする支出が無い・人の支出でない(未登録の支出)→ 404 not_found', async () => {
    expect(await (await send('/api/review/ack-no-statement', 'POST', { expenseId: 999999 })).json()).toEqual({ error: 'not_found' })
    await importCsv([{ date: day(1), amount: 999 }])
    const [row] = await statementRowsInDb()
    assert(row?.expense_origin === 'statement_purchase' && row.expense_id !== null)
    const res = await send('/api/review/ack-no-statement', 'POST', { expenseId: row.expense_id })
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 404, body: { error: 'not_found' } })
  })
  it('A-2 の 6 行: 現金の支出は出さない', async () => {
    await saveExpense(day(20), 100, 'household_other')
    await importCsv([{ date: day(1), amount: 999 }])
    expect((await list()).filter((i) => i.type === 'no_statement')).toEqual([])
  })
  it('L3 の重複の疑い: 同じ額の紐づけ済みの行があれば印が付く', async () => {
    await saveExpense(day(10), 300) // 行と自動で紐づけられる
    await importCsv([{ date: day(10), amount: 300 }])
    const dup = await saveExpense(day(10), 300) // 同じレシートを 2 回登録した
    const l3 = (await list()).find((i) => i.type === 'no_statement' && i.expense!.id === dup)!
    expect(l3.duplicateSuspects).toHaveLength(1)
  })
})

describe('表 A-3(差あり)', () => {
  async function linkedWithDiff() {
    const p = await saveExpense(day(10), 1000)
    await importCsv([{ date: day(12), amount: 1001 }])
    const [r] = await statementRowIds()
    await send('/api/review/link', 'POST', { statementRowId: r, expenseId: p })
    return { p, r }
  }
  it('A-3 の 1 行: 差 0 は出さない', async () => {
    await saveExpense(day(10), 1000)
    await importCsv([{ date: day(10), amount: 1000 }])
    expect(await list()).toEqual([])
  })
  it('このままは画面で見た差を送り、今の差と違えば 409 changed で覚えない(見ていない差を確認済みにしない)', async () => {
    const { p } = await linkedWithDiff()
    const res = await send('/api/review/ack-diff', 'POST', { expenseId: p, diff: 5 })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'changed' })
    expect(await list()).toEqual([expect.objectContaining({ type: 'diff', diff: 1 })])
    expect((await send('/api/review/ack-diff', 'POST', { expenseId: p, diff: 1 })).status).toBe(200)
    expect(await list()).toEqual([])
  })
  it('A-3 の 3 行: 差 1 は L4。A-3 の 2 行: このままにすると出ない。差が変わるとまた出る', async () => {
    const { p } = await linkedWithDiff()
    expect(await list()).toEqual([expect.objectContaining({ type: 'diff', diff: 1 })])
    expect((await send('/api/review/ack-diff', 'POST', { expenseId: p })).status).toBe(200)
    expect(await list()).toEqual([])
    // 支出の額を直して差が -1 → また出る
    await send(`/api/expenses/${p}`, 'PUT', {
      baseUpdatedAt: await versionOf(p, token),
      occurredOn: day(10),
      storeName: '店',
      paymentMethod: 'rakuten_card', fromAssetId: null,
      items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 1002, stockItemId: null, stockQuantity: null }],
      adjustments: [],
    })
    expect(await list()).toEqual([expect.objectContaining({ type: 'diff', diff: -1 })])
  })
  it('「別の買い物」で外すと、行は未登録の支出になり、組は候補に戻らない', async () => {
    const { p, r } = await linkedWithDiff()
    expect((await send('/api/review/reject', 'POST', { statementRowId: r, expenseId: p })).status).toBe(200)
    const ch = (await statementRowsInDb()).find((c) => c.id === r)
    expect(ch!.expense_origin).toBe('statement_purchase')
    expect((await list()).some((i) => i.type === 'row_candidates')).toBe(false)
  })
})

describe('支出 1 : 明細データ N(通販の分割発送)', () => {
  it('2 行を 1 つの支出に足すと、差は 0 になり未登録の支出は消える', async () => {
    const p = await saveExpense(day(10), 5000)
    await importCsv([
      { date: day(12), amount: 3200, shop: 'A' },
      { date: day(14), amount: 1800, shop: 'B' },
    ])
    const [r1, r2] = await statementRowIds()
    await send('/api/review/link', 'POST', { statementRowId: r1, expenseId: p })
    await send('/api/review/link', 'POST', { statementRowId: r2, expenseId: p })
    expect(await list()).toEqual([])
    const origins = (await expenseRows()).map((r) => r.origin)
    expect(origins).toEqual(['person'])
  })
  it('人の支出に紐づけられた行は付け替えられない(先に外す)', async () => {
    const a = await saveExpense(day(10), 100)
    const b = await saveExpense(day(11), 100)
    await importCsv([{ date: day(10), amount: 100 }])
    const [r] = await statementRowIds()
    const ch = (await statementRowsInDb()).find((c) => c.id === r)
    expect(ch!.expense_id).toBe(a)
    const res = await send('/api/review/link', 'POST', { statementRowId: r, expenseId: b })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'statement_row_already_linked' }) // 画面(Review.tsx)が見る値
  })
})

// 表の行の検査(基盤 §6)で見つかったテストの無い行(A-1 の 1 行・A-2 の 2 行・表 B の B1・B2・B4・B5・B8・B9)
async function editExpense(id: number, occurredOn: string, amount: number, paymentMethod = 'rakuten_card') {
  const res = await send(`/api/expenses/${id}`, 'PUT', {
    baseUpdatedAt: await versionOf(id, token),
    occurredOn,
    storeName: '店',
    paymentMethod,
    fromAssetId: null,
    items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: amount, stockItemId: null, stockQuantity: null }],
    adjustments: [],
  })
  expect(res.status).toBe(200)
}
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const mergeFor = async (p: number) => (await list()).find((i) => i.type === 'merge_candidates' && i.expense!.id === p)

describe('表 A-1・表 A-2 の残りの行', () => {
  it('A-1 の 1 行: 人の支出に紐づけられた行は、同じ日・同じ額の支出が増えても外さない', async () => {
    const p1 = await saveExpense(day(10), 400)
    await importCsv([{ date: day(10), amount: 400 }])
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: p1, expense_origin: 'person' })
    await saveExpense(day(10), 400)
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: p1, expense_origin: 'person' })
  })
  it('A-2 の 2 行: 候補が紐づけられていない行だけの支出は、P の項目を出さない(L1 の候補として出る)', async () => {
    const p = await saveExpense(day(10), 500)
    await importCsv([{ date: day(12), amount: 500 }])
    const items = await list()
    expect(items).toEqual([expect.objectContaining({ type: 'row_candidates', candidates: [expect.objectContaining({ id: p })] })])
  })
})

describe('表 B(未登録の支出のある行と、保存・直した人の支出 P)', () => {
  it('B1: P に紐づけた行があれば、未登録の支出の行とは関係しない', async () => {
    const p = await saveExpense(day(5), 700)
    await importCsv([{ date: day(5), amount: 700, shop: 'A' }, { date: day(10), amount: 700, shop: 'B' }])
    const [x, r] = await statementRowsInDb()
    expect(x).toMatchObject({ expense_id: p, expense_origin: 'person' })
    expect(r!.expense_origin).toBe('statement_purchase')
    await editExpense(p, day(10), 700) // 同じ日・同じ額になっても P は自由でない
    expect((await statementRowsInDb())[1]!.expense_origin).toBe('statement_purchase')
    expect(await mergeFor(p)).toBeUndefined()
  })
  it('B2: 拒否済みの組は、同じ日・同じ額に直してもまとめない', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const p = await saveExpense(day(12), 1200)
    const [r] = await statementRowsInDb()
    expect((await send('/api/review/reject', 'POST', { statementRowId: r!.id, expenseId: p })).status).toBe(200)
    await editExpense(p, day(10), 1200)
    expect((await statementRowsInDb())[0]!.expense_origin).toBe('statement_purchase')
    expect(await mergeFor(p)).toBeUndefined()
  })
  it('B4: 日の差 31 日は関係しない。境の 30 日は B6 でまとめる候補', async () => {
    await importCsv([{ date: day(1), amount: 900 }])
    const far = await saveExpense(addDays(day(1), 31), 900)
    expect(await mergeFor(far)).toBeUndefined()
    const near = await saveExpense(addDays(day(1), 30), 900)
    expect(await mergeFor(near)).toBeDefined()
    expect((await statementRowsInDb())[0]!.expense_origin).toBe('statement_purchase')
  })
  it('B5: 日の差 1〜30 日で方法が矛盾する(現金)なら関係しない', async () => {
    await importCsv([{ date: day(10), amount: 600 }])
    const p = await saveExpense(day(11), 600, 'household_other')
    expect(await mergeFor(p)).toBeUndefined()
    expect((await statementRowsInDb())[0]!.expense_origin).toBe('statement_purchase')
  })
  it('B8: 同じ日・同じ額でも D(P) が 2 つ(未登録の支出が 2 行)なら自動でまとめず、まとめる候補に両方出す', async () => {
    await importCsv([{ date: day(10), amount: 1200, shop: 'A' }, { date: day(10), amount: 1200, shop: 'B' }])
    const p = await saveExpense(day(10), 1200)
    expect((await statementRowsInDb()).map((c) => c.expense_origin)).toEqual(['statement_purchase', 'statement_purchase'])
    expect((await mergeFor(p))!.statementRows).toHaveLength(2)
  })
  it('B9: 同じ日・同じ額で方法が矛盾する(現金)なら、自動でまとめずまとめる候補に出す', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const p = await saveExpense(day(10), 1200, 'household_other')
    expect((await statementRowsInDb())[0]!.expense_origin).toBe('statement_purchase')
    expect(await mergeFor(p)).toBeDefined()
  })
})

describe('探して足す(データと照合 §4.9)', () => {
  type Found = { expenses?: { id: number; amount: number }[]; statementRows?: { id: number; amount: number }[] }
  const search = async (q: string) => (await send(`/api/review/search?${q}`, 'GET')).json<Found>()
  it('明細データから: 前後 31 日の人の支出を、額の差・日付の差の小さい順に。拒否した組と 32 日離れたものは出さない', async () => {
    await importCsv([{ date: day(10), amount: 1000 }])
    const [row] = await statementRowIds()
    // 明細の取り込みで行は未登録の支出になる(同じ額の支出が無い)。その後に人の支出を作る
    const near = await saveExpense(day(11), 1100)
    const exact = await saveExpense(day(20), 900)
    const farDate = new Date(Date.parse(`${day(10)}T00:00:00Z`) + 32 * 86_400_000).toISOString().slice(0, 10)
    await saveExpense(farDate, 1000)
    const rejected = await saveExpense(day(12), 1000)
    expect((await send('/api/review/reject', 'POST', { statementRowId: row, expenseId: rejected })).status).toBe(200)
    const found = await search(`statementRow=${row}`)
    expect(found.expenses!.map((e) => e.id)).toEqual([near, exact])
  })
  it('人の支出から: 人の支出に紐づけられていない行(未登録の支出の行を含む)を額の差の小さい順に', async () => {
    await importCsv([
      { date: day(10), amount: 1000, shop: 'A' },
      { date: day(11), amount: 2000, shop: 'B' },
    ])
    const [a, b] = await statementRowIds()
    const p = await saveExpense(day(15), 1900, 'household_other')
    const found = await search(`expense=${p}`)
    expect(found.statementRows!.map((c) => c.id)).toEqual([b, a])
  })
  it('引数はどちらか 1 つ。相手が無ければ 404', async () => {
    expect((await send('/api/review/search', 'GET')).status).toBe(400)
    expect((await send('/api/review/search?statementRow=1&expense=1', 'GET')).status).toBe(400)
    expect((await send('/api/review/search?statementRow=999999', 'GET')).status).toBe(404)
    expect((await send('/api/review/search?expense=999999', 'GET')).status).toBe(404)
  })
  it('一覧の口は決済方法の名前も返す', async () => {
    const body = await (await send('/api/review', 'GET')).json<{ paymentMethods: { code: string; label: string }[] }>()
    expect(body.paymentMethods.find((p) => p.code === 'cash')).toEqual({ code: 'cash', label: '現金' })
  })
})
