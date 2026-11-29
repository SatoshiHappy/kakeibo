// 表 VR: 読んだ後に変わった記録への書き込み(消す・商品カテゴリだけ直す・繰り返し入力の直し・紐づける・別の買い物・自動の紐づけ・予算)。
// 正本: docs/設計/データと照合.md の表 VR。守りの条件は層の文に古い読みの値を渡して流し(runWrites)、口の返し方(読み直しの規則・やり直し)は
// テストの間だけ置くトリガーで書く時の状態を変えて確かめる(withInterrupt。口では書く前の割り込みを起こせない)
import { addMonths } from '../shared/dates'
import { beforeEach, describe, expect, it } from 'vitest'
import { kindsWith } from '../shared/kinds'
import { clearBudgetOnChange, upsertBudget } from '../worker/db/budgets'
import { claimVersionOf, deleteExpense, personExpense } from '../worker/db/entries'
import { insertRejection } from '../worker/db/match_rejections'
import { all, run } from '../worker/db/run'
import { setItemCategory } from '../worker/db/items'
import { updateRecurring } from '../worker/db/recurring_entries'
import { linkKeyToPerson, linkToPerson, refuseStaleAutoLink, refuseUnlinked } from '../worker/db/statement_rows'
import { accessToken, deletePathOf, request, serveTestCerts, statementCsv, versionOf } from './helpers'
import { addUser, budgetRowCount, clearTables, withHouseholdDb, runWrites, statementRowKey, statementRowsInDb, withInterrupt } from './db'

let token: string
let seq = 0

const now = new Date(Date.now() + 9 * 3600_000)
const thisMonth = now.toISOString().slice(0, 7)
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
const prevMonth = prev.toISOString().slice(0, 7)
const day = (d: number) => `${prevMonth}-${String(d).padStart(2, '0')}`

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports', 'budgets', 'recurring_entries')
})

const auth = () => ({ 'cf-access-jwt-assertion': token })
const json = (method: string, body?: unknown) => ({ method, headers: { ...auth(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const get = <T>(path: string) => request(path, { headers: auth() }).then((r) => r.json<T>())
const STALE = '2000-01-01T00:00:00Z'
/** 口の応答の状態と誤りの名前 */
const outcome = async (res: Response) => ({ status: res.status, error: res.status >= 400 ? (await res.json<{ error: string }>()).error : null })

/** 人の支出を保存して id と自然な鍵を返す(商品 2 つ。商品カテゴリ 1。楽天カード = 明細データの相手になる) */
async function saveExpense(occurredOn: string, amount: number) {
  const key = `v-${++seq}`
  const res = await request(
    '/api/expenses',
    json('POST', {
      clientRequestId: key,
      receiptId: null,
      occurredOn,
      storeName: '店',
      paymentMethod: 'rakuten_card',
      fromAssetId: null,
      items: [
        { name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: amount - 1 },
        { name: 'b', itemCategoryId: 1, taxRate: null, baseAmount: 1 },
      ],
      adjustments: [],
    }),
  )
  expect(res.status).toBe(201)
  return { id: (await res.json<{ id: number }>()).id, key }
}

async function importCsv(lines: { date: string; amount: number }[]) {
  const form = new FormData()
  form.set('file', new File([statementCsv(lines, thisMonth)], 'enavi.csv', { type: 'text/csv' }))
  return request('/api/statements', { method: 'POST', headers: auth(), body: form })
}

const itemCategoriesOf = async (id: number) => (await get<{ items: { itemCategoryId: number }[] }>(`/api/expenses/${id}`)).items.map((i) => i.itemCategoryId)
const patch = (id: number, position: number, itemCategoryId: number, baseUpdatedAt: string) =>
  request(`/api/expenses/${id}/items/${position}`, json('PATCH', { itemCategoryId, baseUpdatedAt }))

describe('支出を消す(表 VR の VR1〜VR6)', () => {
  it('VR1 支出が無い → 404', async () => {
    expect(await outcome(await request(`/api/expenses/999999?baseUpdatedAt=${STALE}`, json('DELETE')))).toEqual({ status: 404, error: 'not_found' })
  })
  it('VR2 明細データから作った支出 → 409 expense_from_statement_is_fixed', async () => {
    expect((await importCsv([{ date: day(3), amount: 900 }])).status).toBe(201)
    const [row] = await statementRowsInDb()
    expect(await outcome(await request(await deletePathOf(row!.expense_id!, token), json('DELETE')))).toEqual({ status: 409, error: 'expense_from_statement_is_fixed' })
  })
  it('VR3 送った版が今の版と違う(開いた後にほかの人が直した)→ 409 changed で消さない。版を送らなければ 400(起きない組み合わせ)', async () => {
    const { id } = await saveExpense(day(4), 500)
    expect(await outcome(await request(`/api/expenses/${id}?baseUpdatedAt=${STALE}`, json('DELETE')))).toEqual({ status: 409, error: 'changed' })
    expect(await outcome(await request(`/api/expenses/${id}`, json('DELETE')))).toEqual({ status: 400, error: 'invalid_query' })
    expect((await request(`/api/expenses/${id}`, { headers: auth() })).status).toBe(200)
  })
  it('VR4 書く時に読んだ版の行を消せなかった(支出は残っている)→ batch ごと断る。口は読み直して 409 changed', async () => {
    const { id } = await saveExpense(day(4), 500)
    await expect(runWrites(...deleteExpense(id, STALE))).rejects.toThrow(/NOT NULL constraint failed: entries\.updated_at/)
    const res = await withInterrupt('BEFORE DELETE ON entries BEGIN SELECT RAISE(IGNORE); END', async () => request(await deletePathOf(id, token), json('DELETE')))
    expect(await outcome(res)).toEqual({ status: 409, error: 'changed' })
    expect((await request(`/api/expenses/${id}`, { headers: auth() })).status).toBe(200)
  })
  it('VR5 書く時にもう無い(ほかの端末が消した)→ 消す文は 0 行で通る(口は 204)', async () => {
    const { id } = await saveExpense(day(4), 500)
    const opened = await versionOf(id, token)
    expect((await request(await deletePathOf(id, token), json('DELETE'))).status).toBe(204)
    await runWrites(...deleteExpense(id, opened))
  })
  it('VR6 版が同じ → 204 で消す', async () => {
    const { id } = await saveExpense(day(4), 500)
    expect((await request(await deletePathOf(id, token), json('DELETE'))).status).toBe(204)
    expect((await request(`/api/expenses/${id}`, { headers: auth() })).status).toBe(404)
  })
})

describe('商品カテゴリだけ直す(表 VR の VR7〜VR12)', () => {
  it('VR7 その位置の商品が無い・支出が無い → 404', async () => {
    const { id } = await saveExpense(day(6), 500)
    expect(await outcome(await patch(id, 9, 2, await versionOf(id, token)))).toEqual({ status: 404, error: 'not_found' })
    expect(await outcome(await patch(999999, 1, 2, STALE))).toEqual({ status: 404, error: 'not_found' })
  })
  it('VR8 送った版が今の版と違う → 409 changed で直さない', async () => {
    const { id } = await saveExpense(day(6), 500)
    expect(await outcome(await patch(id, 1, 2, STALE))).toEqual({ status: 409, error: 'changed' })
    expect(await itemCategoriesOf(id)).toEqual([1, 1])
  })
  it('VR9 版が同じで商品カテゴリが使えない → 400 invalid_item_category', async () => {
    const { id } = await saveExpense(day(6), 500)
    expect(await outcome(await patch(id, 1, 999999, await versionOf(id, token)))).toEqual({ status: 400, error: 'invalid_item_category' })
  })
  it('VR10 書く時に読んだ版で版を進められなかった(支出は残っている)→ batch ごと断って直さない。口は読み直して 409 changed', async () => {
    const { id } = await saveExpense(day(6), 500)
    await expect(runWrites(...claimVersionOf(id, STALE, '2030-01-01T00:00:00Z'), setItemCategory(id, 1, 2))).rejects.toThrow(/NOT NULL constraint failed: entries\.updated_at/)
    // 版を進める文だけを飛ばす(断る文は版を NULL にするので飛ばさない)
    const res = await withInterrupt('BEFORE UPDATE OF updated_at ON entries WHEN NEW.updated_at IS NOT NULL BEGIN SELECT RAISE(IGNORE); END', async () =>
      patch(id, 1, 2, await versionOf(id, token)),
    )
    expect(await outcome(res)).toEqual({ status: 409, error: 'changed' })
    expect(await itemCategoriesOf(id)).toEqual([1, 1])
  })
  it('VR11 書く時に支出が無い → 文は 0 行で通り、口は書いた後の読みで 404', async () => {
    const { id } = await saveExpense(day(6), 500)
    const opened = await versionOf(id, token)
    // 商品カテゴリを書いた直後に支出が消された状態(batch は通るので取り消されない)
    const res = await withInterrupt('AFTER UPDATE OF category_id ON items BEGIN DELETE FROM entries WHERE id = NEW.entry_id; END', () => patch(id, 1, 2, opened))
    expect(await outcome(res)).toEqual({ status: 404, error: 'not_found' })
  })
  it('VR12 版が同じ → 直して進めた版を返し、続けて直すときはその版で通る(前の版は断る)', async () => {
    const { id } = await saveExpense(day(6), 500)
    const opened = await versionOf(id, token)
    const first = await patch(id, 1, 2, opened)
    expect(first.status).toBe(200)
    const { updatedAt } = await first.json<{ id: number; updatedAt: string }>()
    expect(updatedAt).toBe(await versionOf(id, token))
    expect(updatedAt > opened).toBe(true)
    expect((await patch(id, 2, 2, opened)).status).toBe(409)
    expect((await patch(id, 2, 2, updatedAt)).status).toBe(200)
    expect(await itemCategoriesOf(id)).toEqual([2, 2])
  })
})

describe('繰り返し入力を直す(表 VR の VR13〜VR16)', () => {
  const body = { name: '家賃', itemCategoryId: 4, amount: 90000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27 }
  async function newRecurring() {
    const res = await request('/api/recurring', json('POST', { clientRequestId: `vr-${++seq}`, ...body, nextOn: '2030-01-27' }))
    expect(res.status).toBe(201)
    return (await res.json<{ id: number }>()).id
  }
  const versionOfRecurring = async (id: number) => (await get<{ items: { id: number; updatedAt: string }[] }>('/api/recurring')).items.find((i) => i.id === id)!.updatedAt
  const put = (id: number, b: object) => request(`/api/recurring/${id}`, json('PUT', { ...body, nextOn: '2030-01-27', ...b }))

  it('VR13 登録が無い・止めた → 404', async () => {
    expect(await outcome(await put(999999, { baseUpdatedAt: STALE }))).toEqual({ status: 404, error: 'not_found' })
    const id = await newRecurring()
    const opened = await versionOfRecurring(id)
    expect((await request(`/api/recurring/${id}`, json('DELETE'))).status).toBe(204)
    expect(await outcome(await put(id, { baseUpdatedAt: opened }))).toEqual({ status: 404, error: 'not_found' })
  })
  it('VR14 送った版が今の版と違う → 409 changed。版を送らなければ 400(起きない組み合わせ)', async () => {
    const id = await newRecurring()
    expect(await outcome(await put(id, { amount: 1, baseUpdatedAt: STALE }))).toEqual({ status: 409, error: 'changed' })
    expect((await put(id, { amount: 1 })).status).toBe(400)
  })
  it('VR15 書く時に読んだ版でなくなっていた → 書かない(0 行)。口は読み直して 409 changed', async () => {
    const id = await newRecurring()
    const opened = await versionOfRecurring(id)
    const [res] = await withHouseholdDb((db) => run(db, updateRecurring(id, { ...body, amount: 1, nextOn: '2030-01-27', baseUpdatedAt: STALE }, '2030-01-01T00:00:00Z')))
    expect(res.changes).toBe(0)
    const api = await withInterrupt('BEFORE UPDATE ON recurring_entries BEGIN SELECT RAISE(IGNORE); END', () => put(id, { amount: 1, baseUpdatedAt: opened }))
    expect(await outcome(api)).toEqual({ status: 409, error: 'changed' })
  })
  it('VR16 版が同じ → 直して版を進める(同じ秒の 2 回目も進む)', async () => {
    const id = await newRecurring()
    const opened = await versionOfRecurring(id)
    expect((await put(id, { amount: 1, baseUpdatedAt: opened })).status).toBe(200)
    const next = await versionOfRecurring(id)
    expect(next > opened).toBe(true)
    expect((await put(id, { amount: 2, baseUpdatedAt: opened })).status).toBe(409)
    expect((await put(id, { amount: 2, baseUpdatedAt: next })).status).toBe(200)
  })
})

describe('紐づける・別の買い物・どれでもない(表 VR の VR17〜VR20)', () => {
  /** 未登録の支出に紐づいた明細データ 1 つと、額の違う(自動では紐づかない)人の支出 */
  async function rowAndExpense() {
    expect((await importCsv([{ date: day(8), amount: 800 }])).status).toBe(201)
    const [row] = await statementRowsInDb()
    const p = await saveExpense(day(8), 801)
    return { row: row!, p }
  }
  const link = (statementRowId: number, expenseId: number) => request('/api/review/link', json('POST', { statementRowId, expenseId }))

  it('VR17 書く時に明細データの紐づけ先が読んだときと違う → batch ごと断る。口は読み直して 409 changed', async () => {
    const { row, p } = await rowAndExpense()
    // 口は「紐づいていない(NULL)」と読んだが、書く時には未登録の支出に紐づいている
    await expect(runWrites(linkToPerson(row.id, p.id, null), refuseUnlinked(row.id, p.id))).rejects.toThrow(/NOT NULL constraint failed: statement_rows\.row_key/)
    const res = await withInterrupt("BEFORE UPDATE OF entry_id ON statement_rows WHEN NEW.entry_origin = 'person' BEGIN SELECT RAISE(IGNORE); END", () => link(row.id, p.id))
    expect(await outcome(res)).toEqual({ status: 409, error: 'changed' })
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: row.expense_id, expense_origin: 'statement_purchase' })
  })
  it('VR18 書く時に支出が無い → 外部キーで batch ごと断る。口の読み直しでは無い(404)', async () => {
    const { row, p } = await rowAndExpense()
    expect((await request(await deletePathOf(p.id, token), json('DELETE'))).status).toBe(204)
    await expect(runWrites(linkToPerson(row.id, p.id, row.expense_id), refuseUnlinked(row.id, p.id))).rejects.toThrow(/FOREIGN KEY constraint failed/)
    expect(await withHouseholdDb((db) => all(db, personExpense(p.id)))).toEqual([]) // 口の読み直しでは無い = 404
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: row.expense_id })
  })
  it('VR19 読んだときのまま → 紐づける(200)。断る文は明細データの行を変えない', async () => {
    const { row, p } = await rowAndExpense()
    expect((await link(row.id, p.id)).status).toBe(200)
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: p.id, expense_origin: 'person' })
    expect(await statementRowKey(row.id)).toMatchObject({ source: 'rakuten_card' })
  })
  it('VR20 別の買い物・どれでもない: 書く時に支出が無い → 拒否の行の外部キーで batch ごと断る。口の読み直しでは無い(別の買い物は 404)・ある(409 changed)', async () => {
    const { row, p } = await rowAndExpense()
    const other = await saveExpense(day(8), 802)
    expect((await request(await deletePathOf(p.id, token), json('DELETE'))).status).toBe(204)
    await expect(runWrites(insertRejection(row.id, p.id, 1, '2030-01-01T00:00:00Z'))).rejects.toThrow(/FOREIGN KEY constraint failed/)
    expect(await withHouseholdDb((db) => all(db, personExpense(p.id)))).toEqual([]) // 別の買い物の読み直しでは無い = 404
    expect(await withHouseholdDb((db) => all(db, personExpense(other.id)))).toHaveLength(1) // どれでもないが読み直す明細データ・ほかの支出はある = 409
  })
})

describe('自動の紐づけ(表 VR の VR21〜VR24)', () => {
  async function rowAndExpense() {
    expect((await importCsv([{ date: day(9), amount: 900 }])).status).toBe(201)
    const [row] = await statementRowsInDb()
    const p = await saveExpense(day(9), 901)
    return { row: row!, rowKey: await statementRowKey(row!.id), p, version: await versionOf(p.id, token) }
  }
  /** 突き合わせが決める 2 文(紐づける文と、書けなかったときに断る文) */
  const autoLink = (expense: { key: string; version: string | null }, rowKey: { source: string; rowKey: string }, read: number | null) => [
    linkKeyToPerson(expense, rowKey, read),
    refuseStaleAutoLink(rowKey, read),
  ]
  const stale = /NOT NULL constraint failed: statement_rows\.source/

  it('VR21 明細データの紐づけ先が読んだときと違う → 何もしない(断らない)', async () => {
    const { row, rowKey, p, version } = await rowAndExpense()
    await runWrites(...autoLink({ key: p.key, version }, rowKey, null))
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: row.expense_id, expense_origin: 'statement_purchase' })
  })
  it('VR22 支出の版が読んだときと違う(読んだ後に直された)→ batch ごと断る', async () => {
    const { row, rowKey, p } = await rowAndExpense()
    await expect(runWrites(...autoLink({ key: p.key, version: STALE }, rowKey, row.expense_id))).rejects.toThrow(stale)
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: row.expense_id })
  })
  it('VR22 支出がもう自由でない(読んだ後にほかの明細データが紐づいた)→ batch ごと断る', async () => {
    expect((await importCsv([{ date: day(9), amount: 900 }, { date: day(10), amount: 950 }])).status).toBe(201)
    const [r1, r2] = await statementRowsInDb()
    const p = await saveExpense(day(9), 901)
    const version = await versionOf(p.id, token)
    expect((await request('/api/review/link', json('POST', { statementRowId: r2!.id, expenseId: p.id }))).status).toBe(200)
    await expect(runWrites(...autoLink({ key: p.key, version }, await statementRowKey(r1!.id), r1!.expense_id))).rejects.toThrow(stale)
  })
  it('VR22 その組が読んだ後に「別の買い物」になった → batch ごと断る', async () => {
    const { row, rowKey, p, version } = await rowAndExpense()
    expect((await request('/api/review/reject', json('POST', { statementRowId: row.id, expenseId: p.id }))).status).toBe(200)
    await expect(runWrites(...autoLink({ key: p.key, version }, rowKey, row.expense_id))).rejects.toThrow(stale)
  })
  it('VR22 支出が読んだ後に消された → batch ごと断る', async () => {
    const { row, rowKey, p, version } = await rowAndExpense()
    expect((await request(await deletePathOf(p.id, token), json('DELETE'))).status).toBe(204)
    await expect(runWrites(...autoLink({ key: p.key, version }, rowKey, row.expense_id))).rejects.toThrow(stale)
  })
  it('VR22 別の買い物で紐づけを外して自由になる支出は、読んだ版で照らす(書く時に版が進んでいれば断る)', async () => {
    // 同じ日・同じ額の明細データ 2 つ(R・S)と人の支出 P。P の候補が 2 つなので自動では紐づかない
    expect((await importCsv([{ date: day(14), amount: 1400 }, { date: day(14), amount: 1400 }])).status).toBe(201)
    const [r, s2] = await statementRowsInDb()
    const p = await saveExpense(day(14), 1400)
    expect((await request('/api/review/link', json('POST', { statementRowId: r!.id, expenseId: p.id }))).status).toBe(200)
    // R を「別の買い物」にすると P が自由になり、S と P が自動で紐づく。外す時に P の版が進んだ(ほかの人が直した)とする
    const bump = "BEFORE UPDATE OF entry_id ON statement_rows WHEN NEW.entry_id IS NULL AND OLD.entry_origin = 'person' BEGIN UPDATE entries SET updated_at = '2099-01-01T00:00:00Z' WHERE id = OLD.entry_id; END"
    const refused = await withInterrupt(bump, () => request('/api/review/reject', json('POST', { statementRowId: r!.id, expenseId: p.id })))
    expect(await outcome(refused)).toEqual({ status: 409, error: 'changed' })
    // 割り込みが無ければ通って、S が P に紐づく
    expect((await request('/api/review/reject', json('POST', { statementRowId: r!.id, expenseId: p.id }))).status).toBe(200)
    expect((await statementRowsInDb()).find((x) => x.id === s2!.id)).toMatchObject({ expense_id: p.id, expense_origin: 'person' })
  })
  it('VR23 やり直しでも断られた → 口は 409 changed(支出の保存・取り込み)で、何も書かない', async () => {
    expect((await importCsv([{ date: day(11), amount: 1100 }])).status).toBe(201)
    const before = await statementRowsInDb()
    // 自動の紐づけの書き込みだけを、何度でも飛ばす(断る文は source を書くので飛ばさない)
    const skip = "BEFORE UPDATE OF entry_id ON statement_rows WHEN NEW.entry_origin = 'person' BEGIN SELECT RAISE(IGNORE); END"
    const saved = await withInterrupt(skip, () =>
      request(
        '/api/expenses',
        json('POST', {
          clientRequestId: `v-${++seq}`,
          receiptId: null,
          occurredOn: day(11),
          storeName: '店',
          paymentMethod: 'rakuten_card',
          fromAssetId: null,
          items: [{ name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: 1100 }],
          adjustments: [],
        }),
      ),
    )
    expect(await outcome(saved)).toEqual({ status: 409, error: 'changed' })
    expect(await statementRowsInDb()).toEqual(before)
    await saveExpense(day(12), 1200)
    const imported = await withInterrupt(skip, () => importCsv([{ date: day(11), amount: 1100 }, { date: day(12), amount: 1200 }]))
    expect(await outcome(imported)).toEqual({ status: 409, error: 'changed' })
    expect(await statementRowsInDb()).toEqual(before)
  })
  it('VR24 明細データも支出も読んだときのまま → 紐づける(同じ batch で作る・直す支出は版 null で照らさない)', async () => {
    const { row, rowKey, p, version } = await rowAndExpense()
    await runWrites(...autoLink({ key: p.key, version }, rowKey, row.expense_id))
    expect((await statementRowsInDb())[0]).toMatchObject({ expense_id: p.id, expense_origin: 'person' })
    expect(await statementRowKey(row.id)).toMatchObject({ source: 'rakuten_card' })
    const q = await saveExpense(day(11), 1100)
    expect((await importCsv([{ date: day(9), amount: 900 }, { date: day(12), amount: 1200 }])).status).toBe(201)
    const r2 = (await statementRowsInDb()).find((r) => r.amount === 1200)!
    await runWrites(...autoLink({ key: q.key, version: null }, await statementRowKey(r2.id), r2.expense_id))
    expect((await statementRowsInDb()).find((r) => r.id === r2.id)).toMatchObject({ expense_id: q.id, expense_origin: 'person' })
  })
})

describe('予算(表 VR の VR25〜VR28)と、やめる・種類を変えるときの予算なし(§4.11)', () => {
  async function newItemCategory(kind: string) {
    const res = await request('/api/item-categories', json('POST', { name: `予算の確かめ${++seq}`, kind }))
    expect(res.status).toBe(201)
    return (await res.json<{ id: number }>()).id
  }
  const putBudget = (itemCategoryId: number, amount: number | null) => request('/api/budgets', json('PUT', { itemCategoryId, fromMonth: thisMonth, amount }))
  const budgetOf = async (id: number) =>
    (await get<{ itemCategories: { id: number; budget: number | null }[] }>(`/api/prefs?month=${thisMonth}`)).itemCategories.find((c) => c.id === id)!.budget

  // 表 BC: 前の月・直した月・先の月に予算の行を置き(withM = false なら直した月の行を置かない)、直した後に各月に効く額とその行の月を見る
  const bcMonths = [addMonths(thisMonth, -1), thisMonth, addMonths(thisMonth, 1)]
  const seedBudgets = async (id: number, withM: boolean) => {
    for (const fromMonth of bcMonths.filter((m) => withM || m !== thisMonth))
      expect((await request('/api/budgets', json('PUT', { itemCategoryId: id, fromMonth, amount: 1000 }))).status).toBe(200)
  }
  const budgetsByMonth = (id: number) =>
    Promise.all(
      bcMonths.map(async (m) => {
        const c = (await get<{ itemCategories: { id: number; budget: number | null; budgetFrom: string | null }[] }>(`/api/prefs?month=${m}`)).itemCategories.find((x) => x.id === id)!
        return [c.budget, c.budgetFrom]
      }),
    )
  const clearedAt = () => [[1000, bcMonths[0]], [null, thisMonth], [null, thisMonth]]
  it('BC1・BC2・BC3 やめる(書く時にやめていない)→ 前の月の行は残し、直した月を予算なしにし(行が無くても足す)、先の月の行を消す', async () => {
    for (const withM of [true, false]) {
      const id = await newItemCategory('variable')
      await seedBudgets(id, withM)
      expect((await request(`/api/item-categories/${id}`, json('PATCH', { retired: true }))).status).toBe(200)
      expect(await budgetsByMonth(id)).toEqual(clearedAt())
    }
  })
  it('BC4・BC5・BC6 種類を変える(書く時の種類と違う)→ やめるときと同じ', async () => {
    for (const withM of [true, false]) {
      const id = await newItemCategory('variable')
      await seedBudgets(id, withM)
      expect((await request(`/api/item-categories/${id}`, json('PATCH', { kind: 'fixed' }))).status).toBe(200)
      expect(await budgetsByMonth(id)).toEqual(clearedAt())
    }
  })
  it('BC7 やめるも種類を変えるも当たらない(送らない・同じ種類・やめない)→ 予算の行を変えない', async () => {
    const id = await newItemCategory('variable')
    await seedBudgets(id, true)
    for (const body of [{ name: `予算の確かめ${++seq}` }, { kind: 'variable' }, { retired: false }]) {
      expect((await request(`/api/item-categories/${id}`, json('PATCH', body))).status).toBe(200)
      expect(await budgetsByMonth(id)).toEqual(bcMonths.map((m) => [1000, m]))
    }
  })
  it('VR25 やめた商品カテゴリ → 409 retired_item_category で書かない(やめた月から予算なしのまま)', async () => {
    const id = await newItemCategory('variable')
    expect((await putBudget(id, 3000)).status).toBe(200)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { retired: true }))).status).toBe(200)
    expect(await outcome(await putBudget(id, 5000))).toEqual({ status: 409, error: 'retired_item_category' })
    expect(await budgetOf(id)).toBeNull()
  })
  it('VR26 やめていない・変動費でない → 409 budget_not_variable', async () => {
    const id = await newItemCategory('fixed')
    expect(await outcome(await putBudget(id, 3000))).toEqual({ status: 409, error: 'budget_not_variable' })
  })
  it('VR27 書く時にやめていた・種類が変わっていた → 書かない(0 行)。口は 409 changed', async () => {
    const retired = await newItemCategory('variable')
    expect((await request(`/api/item-categories/${retired}`, json('PATCH', { retired: true }))).status).toBe(200)
    const fixed = await newItemCategory('variable')
    expect((await request(`/api/item-categories/${fixed}`, json('PATCH', { kind: 'fixed' }))).status).toBe(200)
    await runWrites(upsertBudget(retired, thisMonth, 5000, kindsWith('monthly')), upsertBudget(fixed, thisMonth, 5000, kindsWith('monthly')))
    expect(await budgetOf(retired)).toBeNull()
    expect(await budgetOf(fixed)).toBeNull()
    const id = await newItemCategory('variable')
    const res = await withInterrupt('BEFORE INSERT ON budgets BEGIN SELECT RAISE(IGNORE); END', () => putBudget(id, 4000))
    expect(await outcome(res)).toEqual({ status: 409, error: 'changed' })
  })
  it('VR28 書く時もやめていない・変動費 → 200 で書く', async () => {
    const id = await newItemCategory('variable')
    expect((await putBudget(id, 4000)).status).toBe(200)
    expect(await budgetOf(id)).toBe(4000)
    expect((await putBudget(id, null)).status).toBe(200)
    expect(await budgetOf(id)).toBeNull()
  })
  it('やめる・種類を変えるときの予算なしは、書く時の状態で決める(今やめていない・今の種類と違うときだけ書く)', async () => {
    const id = await newItemCategory('variable')
    const write = async (change: { retire: boolean; kind: string | null }) => {
      await runWrites(...clearBudgetOnChange(id, thisMonth, change))
      return budgetRowCount([id], thisMonth)
    }
    expect(await write({ retire: false, kind: null })).toBe(0)
    expect(await write({ retire: false, kind: 'variable' })).toBe(0) // 同じ種類を送っても変えていない
    expect(await write({ retire: false, kind: 'fixed' })).toBe(1)
    await clearTables('budgets')
    expect(await write({ retire: true, kind: null })).toBe(1)
    await clearTables('budgets')
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { retired: true }))).status).toBe(200)
    await clearTables('budgets')
    expect(await write({ retire: true, kind: null })).toBe(0) // もうやめている
    // 読んだ時はやめていたが、書く前にほかの人が戻して予算を入れた → やめる直しが予算なしを書く(codex 5)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { retired: false }))).status).toBe(200)
    expect((await putBudget(id, 3000)).status).toBe(200)
    expect((await request(`/api/item-categories/${id}`, json('PATCH', { retired: true }))).status).toBe(200)
    expect(await budgetOf(id)).toBeNull()
  })
})

// 読み直しの規則の「書いた後の読みで対象が無いときも 404」と「断られた後に読み直してあれば 409 changed」を、作る口・在庫の口にも当てる
describe('作った後・断られた後の読み直し(表 VR の読み直しの規則)', () => {
  const expenseBody = (clientRequestId: string) => ({
    clientRequestId,
    receiptId: null,
    occurredOn: day(8),
    storeName: '店',
    paymentMethod: 'rakuten_card',
    fromAssetId: null,
    items: [{ name: 'a', itemCategoryId: 1, taxRate: null, baseAmount: 300 }],
    adjustments: [],
  })
  it('支出を作る: 作った支出の id を返し、その id で読める', async () => {
    const res = await request('/api/expenses', json('POST', expenseBody(`w-${++seq}`)))
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    expect((await request(`/api/expenses/${id}`, { headers: auth() })).status).toBe(200)
  })
  it('支出を作る: 同時の送り直しで重なって断られ、読み直すまでに消されていた → 404 not_found(500 にしない)', async () => {
    const key = `w-${++seq}`
    const res = await withInterrupt(
      `BEFORE INSERT ON entries WHEN NEW.client_request_id = '${key}' BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: entries.client_request_id'); END`,
      () => request('/api/expenses', json('POST', expenseBody(key))),
    )
    expect(await outcome(res)).toEqual({ status: 404, error: 'not_found' })
  })
  const recurringBody = (clientRequestId: string) => ({ clientRequestId, name: '家賃', itemCategoryId: 4, amount: 101500, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27 })
  it('繰り返し入力を作る: 作った登録の id を返す', async () => {
    const res = await request('/api/recurring', json('POST', recurringBody(`w-${++seq}`)))
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    const { items } = await get<{ items: { id: number }[] }>('/api/recurring')
    expect(items.map((i) => i.id)).toContain(id)
  })
  it('繰り返し入力を作る: 重なって断られ、読み直すまでに無い → 404 not_found(500 にしない)', async () => {
    const key = `w-${++seq}`
    const res = await withInterrupt(
      `BEFORE INSERT ON recurring_entries WHEN NEW.client_request_id = '${key}' BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: recurring_entries.client_request_id'); END`,
      () => request('/api/recurring', json('POST', recurringBody(key))),
    )
    expect(await outcome(res)).toEqual({ status: 404, error: 'not_found' })
  })
  it('在庫の品物を作る: 作った品物の id を返す', async () => {
    const name = `品-${++seq}`
    const res = await request('/api/stock', json('POST', { name, count: 2 }))
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    const { items } = await get<{ items: { id: number; name: string }[] }>('/api/stock')
    expect(items.find((i) => i.id === id)?.name).toBe(name)
  })
  it('U10 在庫の数を入れ直す: 書く時に断られたが、読み直すと品物はあってやめていない → 409 changed(500 にしない)', async () => {
    const { id } = await (await request('/api/stock', json('POST', { name: `品-${++seq}`, count: 2 }))).json<{ id: number }>()
    // 「書く時はやめていて、読み直すまでに戻された」は、口の中で割り込みを起こせないので、書く文を 0 行にして(やめていた時と同じ結果)、
    // 読み直すと品物があってやめていない状態で代える。口の分かれ目は「書いた行が 0」と「読み直した状態」だけなので同じ道を通る。
    // 書く時にやめた品物を断ることそのものは U2 のテスト(stock-api.test.ts)が確かめる
    const res = await withInterrupt('BEFORE INSERT ON stock_moves BEGIN SELECT RAISE(IGNORE); END', () => request(`/api/stock/${id}/count`, json('POST', { count: 5 })))
    expect(await outcome(res)).toEqual({ status: 409, error: 'changed' })
  })
  it('レシートを送る: 同時の送り直しで重なって断られ、読み直すまでに無い → 404 not_found(500 にしない)', async () => {
    const key = `w-${++seq}`
    const form = new FormData()
    form.set('clientRequestId', key)
    form.append('images', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'r.jpg', { type: 'image/jpeg' }))
    const res = await withInterrupt(
      `BEFORE INSERT ON receipts WHEN NEW.client_request_id = '${key}' BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: receipts.client_request_id'); END`,
      () => request('/api/receipts', { method: 'POST', headers: auth(), body: form }),
    )
    expect(await outcome(res)).toEqual({ status: 404, error: 'not_found' })
  })
  it('レシートを送る: 写真を入れた後、読むまでにほかの端末が消した → 404 not_found', async () => {
    const form = new FormData()
    form.set('clientRequestId', `w-${++seq}`)
    form.append('images', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'r.jpg', { type: 'image/jpeg' }))
    const res = await withInterrupt('AFTER INSERT ON receipt_images BEGIN DELETE FROM receipts WHERE id = NEW.receipt_id; END', () =>
      request('/api/receipts', { method: 'POST', headers: auth(), body: form }),
    )
    expect(await outcome(res)).toEqual({ status: 404, error: 'not_found' })
  })
})
