// 取り込み(表 C の C10〜C16)と突き合わせ(表 A-1・表 B・§2.2〜§2.4)を口から通す
import { env } from 'cloudflare:workers'
import { assert, beforeEach, describe, expect, it } from 'vitest'
import { matchWindowDays, reconcileStatements } from '../worker/services/reconcile'
import { addMonths, jstDate } from '../shared/dates'
import { transactOk } from '../worker/db/run'
import { accessToken, deletePathOf, importCsv as importCsvOf, request, saveExpense as saveExpenseOf, serveTestCerts, statementCsv, type StatementLine, versionOf } from './helpers'
import { addUser, setItemCategorySortOrder, clearTables, withHouseholdDb, deleteUncategorizedRole, expenseRows, integrityCounts, runWrites, statementRowsInDb, withoutUncategorized, statementRawCells } from './db'

let token: string
let seq = 0

// 今日から見た「先月の日付」と請求月(今月)を作る。見出しの M は今月の月
const thisMonth = jstDate().slice(0, 7)
const prevMonth = addMonths(thisMonth, -1)
const day = (d: number) => `${prevMonth}-${String(d).padStart(2, '0')}`
type Line = StatementLine

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  // テストごとに明細とすべての支出を消して始める(世帯の DO の記録はファイルの中でテストどうし共有されるため)
  await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports', 'budgets')
})

const auth = () => ({ 'cf-access-jwt-assertion': token })

async function importCsv(lines: Line[]) {
  const res = await importCsvOf(token, lines, thisMonth)
  return { status: res.status, body: await res.json<Record<string, unknown>>() }
}

/** 人の支出を保存して id と自然な鍵(client_request_id)を返す */
const saveExpenseWithKey = (occurredOn: string, amount: number, paymentMethod = 'rakuten_card') =>
  saveExpenseOf(token, occurredOn, amount, { paymentMethod, storeName: 'レシートの店', items: [{ name: '品物', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: amount }] })

const saveExpense = async (occurredOn: string, amount: number, paymentMethod = 'rakuten_card') => (await saveExpenseWithKey(occurredOn, amount, paymentMethod)).id

const statementRows = statementRowsInDb
const uncategorizedId = async () =>
  (await (await request('/api/item-categories', { headers: auth() })).json<{ itemCategories: { id: number; systemRole: string | null }[] }>()).itemCategories.find((c) => c.systemRole === 'uncategorized')!.id
const patchItemCategory = async (id: number, body: object) =>
  expect((await request(`/api/item-categories/${id}`, { method: 'PATCH', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200)

describe('取り込み(表 C)', () => {
  it('C14: 候補の無い新しい行は未登録の支出(未分類)になる', async () => {
    const r = await importCsv([{ date: day(10), amount: 1200 }])
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ billingMonth: thisMonth, rowsNew: 1 })
    const [ch] = await statementRows()
    expect(ch?.expense_origin).toBe('statement_purchase')
    const detail = await (await request(`/api/expenses/${ch!.expense_id}`, { headers: auth() })).json<{ items: { itemCategoryId: number }[] }>()
    expect(detail.items.map((i) => i.itemCategoryId)).toEqual([await uncategorizedId()])
  })
  it('「未分類」の行(system_categories)が無ければ、商品の商品カテゴリが NOT NULL で断られ tx ごと何も書かない(§1.3)', async () => {
    await withoutUncategorized(async () => {
      const r = await importCsv([{ date: day(10), amount: 1200 }])
      expect(r.status).toBe(500)
      expect(await statementRows()).toEqual([])
      expect(await expenseRows()).toEqual([])
    })
    await expect(deleteUncategorizedRole()).rejects.toThrow('system_categories is fixed')
  })
  it('C14: 未登録の支出を 101 件作る取り込みも通る(1 つの文で束ねる値は D1 の上限 100 まで)', async () => {
    // 人の支出が無い(beforeEach で消す)ので、101 件の明細データの全部が未登録の支出になり、1 つの tx で作る鍵が 101 個になる
    const lines = Array.from({ length: 101 }, (_, i) => ({ date: day((i % 28) + 1), shop: `店${i}`, amount: 1000 + i }))
    const r = await importCsv(lines)
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ rowsNew: 101 })
    expect((await expenseRows()).filter((e) => e.origin === 'statement_purchase')).toHaveLength(101)
  })

  it('C10: 同じファイルの取り込み直しは何も増やさない', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const r = await importCsv([{ date: day(10), amount: 1200 }])
    expect(r.body).toMatchObject({ rowsNew: 0, rowsChanged: 0, rowsMissing: 0 })
    expect(await statementRows()).toHaveLength(1)
    expect(await expenseRows()).toHaveLength(1)
  })
  it('同じ中身(同じ日・店・額)の行が 2 つあるファイルは、2 回の買い物として 2 行入れ、未登録の支出も 2 件作る。取り込み直しても増えない(M-6)', async () => {
    const twin = { date: day(10), shop: 'コンビニ', amount: 300 }
    const r = await importCsv([twin, twin])
    expect(r).toMatchObject({ status: 201, body: { rowsNew: 2 } })
    expect(await statementRows()).toHaveLength(2)
    expect((await expenseRows()).filter((e) => e.origin === 'statement_purchase').map((e) => e.amount)).toEqual([300, 300])
    const again = await importCsv([twin, twin])
    expect(again.body).toMatchObject({ rowsNew: 0, rowsChanged: 0, rowsMissing: 0 })
    expect(await statementRows()).toHaveLength(2)
    // 後のファイルで 1 行に減ったら、2 つ目を「前回にあって今回に無い行」に数える(消さない)
    expect((await importCsv([twin])).body).toMatchObject({ rowsNew: 0, rowsMissing: 1 })
  })
  it('C11: 支払方法・手数料が変わった行は飛ばして「変わった行」に数える', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const r = await importCsv([{ date: day(10), amount: 1200, payment: '分割', fee: 30 }])
    expect(r.body).toMatchObject({ rowsNew: 0, rowsChanged: 1 })
    expect((await statementRows())[0]?.fee).toBe(0)
  })
  it('C12: 利用金額 - ・手数料 0 は行だけ入れる(突き合わせない)', async () => {
    await importCsv([{ date: day(1), amount: '-' }, { date: day(10), amount: 100 }])
    const dash = (await statementRows()).find((c) => c.amount === null)!
    expect(dash.expense_id).toBeNull()
  })
  it('C13・C15: 手数料が 0 でなければ手数料の支出(請求月の 1 日)を作る(境: -1・0・1)', async () => {
    await importCsv([
      { date: day(1), amount: '-', fee: 1, shop: 'A' },
      { date: day(2), amount: 500, fee: 0, shop: 'B' },
      { date: day(3), amount: 600, fee: -1, shop: 'C' },
    ])
    const fees = (await expenseRows()).filter((e) => e.origin === 'statement_fee')
    expect(fees.map((f) => [f.spent_on, f.amount]).sort()).toEqual([
      [`${thisMonth}-01`, -1],
      [`${thisMonth}-01`, 1],
    ])
  })
  it('C16: 前回にあって今回に無い行を数える(消さない)', async () => {
    await importCsv([{ date: day(10), amount: 1200, shop: 'A' }, { date: day(11), amount: 300, shop: 'B' }])
    const r = await importCsv([{ date: day(10), amount: 1200, shop: 'A' }])
    expect(r.body).toMatchObject({ rowsMissing: 1 })
    expect(await statementRows()).toHaveLength(2)
  })
  it('止めた取り込みは何も書かない', async () => {
    const form = new FormData()
    form.set('file', new File(['"x"\n'], 'a.csv'))
    const res = await request('/api/statements', { method: 'POST', headers: auth(), body: form })
    expect(res.status).toBe(422)
    expect((await (await request('/api/statements', { headers: auth() })).json<{ latest: unknown[] }>()).latest).toEqual([])
  })
})

describe('突き合わせ: レシートが先、明細が後', () => {
  it('同じ日・同じ額は自動で紐づける(表 A-1 の 2 行)。未登録の支出は作らない', async () => {
    const p = await saveExpense(day(10), 1200)
    await importCsv([{ date: day(10), amount: 1200 }])
    const [ch] = await statementRows()
    expect(ch).toMatchObject({ expense_id: p, expense_origin: 'person' })
    expect(await expenseRows()).toHaveLength(1)
  })
  it('日付がずれた候補は紐づけず、未登録の支出も作らない(6 行)', async () => {
    await saveExpense(day(10), 1200)
    await importCsv([{ date: day(12), amount: 1200 }])
    const [ch] = await statementRows()
    expect(ch?.expense_id).toBeNull()
    expect(await expenseRows()).toHaveLength(1)
  })
  it('現金の支出は同じ日でも自動では紐づけない(3 行)', async () => {
    await saveExpense(day(10), 1200, 'household_other')
    await importCsv([{ date: day(10), amount: 1200 }])
    expect((await statementRows())[0]?.expense_id).toBeNull()
  })
})

describe('突き合わせ: 明細が先、レシートが後(表 B)', () => {
  it('B7: 同じ日・同じ額のレシートは未登録の支出と自動でまとまる', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const [before] = await statementRows()
    expect(before?.expense_origin).toBe('statement_purchase')
    const p = await saveExpense(day(10), 1200)
    const [after] = await statementRows()
    expect(after).toMatchObject({ expense_id: p, expense_origin: 'person' })
    const rows = await expenseRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.origin).toBe('person')
  })
  it('B6: 日付がずれたレシートはまとめない(未登録の支出は残る)', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    await saveExpense(day(12), 1200)
    expect((await statementRows())[0]?.expense_origin).toBe('statement_purchase')
    expect(await expenseRows()).toHaveLength(2)
  })
  it('B3: 額が違うレシートは関係しない', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    await saveExpense(day(10), 1100)
    expect((await statementRows())[0]?.expense_origin).toBe('statement_purchase')
  })
})

describe('人の支出を消す・直す(§2.2)', () => {
  it('紐づけられた支出を消すと、行は未登録の支出に戻る(候補が無くなる → 7 行)', async () => {
    const p = await saveExpense(day(10), 1200)
    await importCsv([{ date: day(10), amount: 1200 }])
    const res = await request(await deletePathOf(p, token), { method: 'DELETE', headers: auth() })
    expect(res.status).toBe(204)
    const [ch] = await statementRows()
    expect(ch?.expense_origin).toBe('statement_purchase')
    expect((await expenseRows()).map((e) => e.origin)).toEqual(['statement_purchase'])
  })
  it('候補だった支出の日付を直して候補でなくなると、行は未登録の支出になる', async () => {
    const p = await saveExpense(day(10), 1200)
    await importCsv([{ date: day(12), amount: 1200 }]) // 6 行: 何もしない
    expect((await statementRows())[0]?.expense_id).toBeNull()
    const res = await request(`/api/expenses/${p}`, {
      method: 'PUT',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        baseUpdatedAt: await versionOf(p, token),
        occurredOn: day(10),
        storeName: 'x',
        paymentMethod: 'rakuten_card', fromAssetId: null,
        items: [{ name: '品物', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 999 }], // 額を変えた
        adjustments: [],
      }),
    })
    expect(res.status).toBe(200)
    expect((await statementRows())[0]?.expense_origin).toBe('statement_purchase')
  })
  it('未登録の支出は消せない', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const [e] = await expenseRows()
    assert(e)
    expect((await request(await deletePathOf(e.id, token), { method: 'DELETE', headers: auth() })).status).toBe(409)
  })
})

describe('手数料の支出の商品カテゴリ(表 F)', () => {
  // 楽天カードで払った人の支出を、商品ごとの [商品カテゴリ, 額, 負担?, 負担の人?] で作る
  async function saveItems(occurredOn: string, items: [number, number, string?, number?][]) {
    const res = await request('/api/expenses', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        clientRequestId: `f-${++seq}`,
        receiptId: null,
        occurredOn,
        storeName: 'レシートの店',
        paymentMethod: 'rakuten_card',
        items: items.map(([itemCategoryId, baseAmount, burden = 'household', burdenUserId = null]) => ({ name: '品物', itemCategoryId, burden, burdenUserId, taxRate: null, baseAmount })),
        adjustments: [],
      }),
    })
    expect(res.status).toBe(201)
    return (await res.json<{ id: number }>()).id
  }
  const uncategorized = uncategorizedId
  // 手数料の支出の商品カテゴリを、元にした行の店の名前ごとに返す
  // 手数料の支出の日付は請求月の 1 日(routes/statements.ts)なので、請求月(今月)の一覧から引く
  const feeItemCategories = async () => {
    type L = { expenses: { origin: string; storeName: string; itemCategoryIds: number[] }[] }
    const { expenses } = await (await request(`/api/expenses?month=${thisMonth}`, { headers: auth() })).json<L>()
    return Object.fromEntries(expenses.filter((e) => e.origin === 'statement_fee').map((e) => [e.storeName, e.itemCategoryIds[0]]))
  }

  it('F1: 額のある行が紐づけられていない(候補が 2 つ)なら未分類', async () => {
    await saveItems(day(5), [[1, 500]])
    await saveItems(day(5), [[3, 500]])
    await importCsv([{ date: day(5), amount: 500, fee: 30, shop: 'A' }])
    expect((await statementRows())[0]?.expense_id).toBeNull()
    expect(await feeItemCategories()).toEqual({ A: await uncategorized() })
  })
  it('F2: 紐づけた支出の商品カテゴリが 1 種類ならその商品カテゴリ(人の支出・未登録の支出)', async () => {
    await saveItems(day(5), [[3, 500], [3, 200]])
    await importCsv([
      { date: day(5), amount: 700, fee: 30, shop: 'A' },
      { date: day(6), amount: 900, fee: 40, shop: 'B' },
    ])
    expect(await feeItemCategories()).toEqual({ A: 3, B: await uncategorized() })
  })
  it('F3: 商品カテゴリが 2 種類以上なら額の合計が最も大きい商品カテゴリ。同じ額なら並び順が先(J8)', async () => {
    // 並び順と ID が逆になるように、日用品(3)を食費(1)より前に並べる
    await setItemCategorySortOrder(1, 3)
    await setItemCategorySortOrder(3, 1)
    try {
      await saveItems(day(5), [[1, 200], [3, 250], [1, 100]]) // 食費 300 > 日用品 250: 並び順が後でも額で食費
      await saveItems(day(6), [[1, 250], [3, 250]]) // 同じ額: 並び順が先の日用品
      await importCsv([
        { date: day(5), amount: 550, fee: 30, shop: 'A' },
        { date: day(6), amount: 500, fee: 40, shop: 'B' },
      ])
      expect(await feeItemCategories()).toEqual({ A: 1, B: 3 })
    } finally {
      await setItemCategorySortOrder(1, 1)
      await setItemCategorySortOrder(3, 3)
    }
  })
  it('F3: 同じ額で並び順も同じなら、商品カテゴリの ID が小さい方(J8)', async () => {
    await setItemCategorySortOrder(3, 1)
    try {
      await saveItems(day(6), [[3, 250], [1, 250]])
      await importCsv([{ date: day(6), amount: 500, fee: 40, shop: 'B' }])
      expect(await feeItemCategories()).toEqual({ B: 1 })
    } finally {
      await setItemCategorySortOrder(3, 3)
    }
  })
  // 手数料の支出の商品の負担と人を、元にした行の店の名前ごとに返す
  const feeBurdens = async () => {
    type L = { expenses: { id: number; origin: string; storeName: string }[] }
    type D = { items: { burden: string; burdenUserId: number | null }[] }
    const { expenses } = await (await request(`/api/expenses?month=${thisMonth}`, { headers: auth() })).json<L>()
    const fees = expenses.filter((e) => e.origin === 'statement_fee')
    return Object.fromEntries(
      await Promise.all(fees.map(async (e) => [e.storeName, (await (await request(`/api/expenses/${e.id}`, { headers: auth() })).json<D>()).items.map((i) => [i.burden, i.burdenUserId])[0]])),
    )
  }
  it('表 F の注(BD2・BD4): 手数料の支出は、元の支出の商品で額の和が最も大きい負担と人を引き継ぐ。同じ額なら表 BD の行の順。紐づけが無ければ家計費', async () => {
    const me = (await (await request('/api/me', { headers: auth() })).json<{ id: number }>()).id
    await saveItems(day(5), [[1, 200], [14, 500, 'extra']]) // 特別費 500 > 家計費 200
    await saveItems(day(6), [[1, 300, 'personal', me], [1, 300]]) // 同じ額: 家計費(BD1)が自費(BD4)より先
    await saveItems(day(7), [[1, 100], [1, 400, 'personal', me]]) // 自費 400
    await importCsv([
      { date: day(5), amount: 700, fee: 30, shop: 'A' },
      { date: day(6), amount: 600, fee: 30, shop: 'B' },
      { date: day(7), amount: 500, fee: 30, shop: 'C' },
      { date: day(8), amount: 900, fee: 40, shop: 'D' },
    ])
    expect(await feeBurdens()).toEqual({ A: ['extra', null], B: ['household', null], C: ['personal', me], D: ['household', null] })
  })
  it('F9: 選んだ商品カテゴリがやめた商品カテゴリなら未分類', async () => {
    await saveItems(day(5), [[12, 700]])
    await importCsv([{ date: day(5), amount: 700, shop: 'A' }, { date: day(20), amount: 100, shop: 'Z' }])
    await patchItemCategory(12, { retired: true })
    try {
      await importCsv([{ date: day(5), amount: '-', fee: 30, shop: 'A' }, { date: day(21), amount: 100, shop: 'Y' }])
      expect(await feeItemCategories()).toEqual({ A: await uncategorized() })
    } finally {
      await patchItemCategory(12, { retired: false })
    }
  })
  it('F4・F5: 額が - で、同じ利用日・店・利用者の額のある行が 0 か 2 以上なら未分類', async () => {
    await importCsv([
      { date: day(3), amount: '-', fee: 10, shop: 'ない' },
      { date: day(4), amount: 300, shop: 'ふたつ' },
      { date: day(4), amount: 400, shop: 'ふたつ' },
      { date: day(4), amount: '-', fee: 20, shop: 'ふたつ' },
    ])
    const u = await uncategorized()
    expect(await feeItemCategories()).toEqual({ ない: u, ふたつ: u })
  })
  it('F6・F7・F8: 額が - で、元の行がちょうど 1 つなら、その紐づけに従う', async () => {
    await saveItems(day(5), [[1, 500], [3, 100]]) // B の元(F8: 食費 500 > 日用品 100)
    await saveItems(day(7), [[5, 800]]) // C の元(F7)
    await saveItems(day(9), [[1, 600]]) // A の元を紐づけさせない候補(F6: 2 つ)
    await saveItems(day(9), [[3, 600]])
    // 1 か月目の行を先の取り込みで入れ、2 か月目の行(-)は後の取り込みで入れる(請求月を決めるため、後の取り込みにも額のある行 Z を 1 つ入れる。C7)
    await importCsv([
      { date: day(9), amount: 600, shop: 'A' },
      { date: day(5), amount: 600, shop: 'B' },
      { date: day(7), amount: 800, shop: 'C' },
    ])
    const second = await importCsv([
      { date: day(9), amount: '-', fee: 10, shop: 'A' },
      { date: day(5), amount: '-', fee: 20, shop: 'B' },
      { date: day(7), amount: '-', fee: 30, shop: 'C' },
      { date: day(20), amount: 100, shop: 'Z' },
    ])
    expect(second).toMatchObject({ status: 201 })
    expect(await feeItemCategories()).toEqual({ A: await uncategorized(), B: 1, C: 5 })
  })
  it('後で元の支出の商品カテゴリを直しても、手数料の支出の商品カテゴリはついていかない(J7)', async () => {
    await saveItems(day(5), [[3, 700]])
    await importCsv([{ date: day(5), amount: 700, fee: 30, shop: 'A' }])
    const p = (await statementRows())[0]?.expense_id
    assert(typeof p === 'number')
    expect((await request(`/api/expenses/${p}/items/1`, {
      method: 'PATCH',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ itemCategoryId: 1, baseUpdatedAt: await versionOf(p, token) }),
    })).status).toBe(200)
    expect(await feeItemCategories()).toEqual({ A: 3 })
  })
})

describe('整合の問い合わせ(§3.0。どれも 0 件)', () => {
  it('取り込み・保存・削除の後に食い違いが残らない', async () => {
    const a = await saveExpense(day(5), 100)
    await saveExpense(day(6), 200, 'household_other')
    await importCsv([
      { date: day(5), amount: 100, shop: 'A' },
      { date: day(6), amount: 200, shop: 'B' },
      { date: day(7), amount: 300, shop: 'C' },
      { date: day(8), amount: '-', fee: 10, shop: 'D' },
    ])
    await request(await deletePathOf(a, token), { method: 'DELETE', headers: auth() })
    expect(await integrityCounts()).toEqual({ orphanStatementPurchases: 0, expensesWithoutItems: 0 })
  })
})

describe('明細データに残す楽天カードの列(データと照合 §1.9)', () => {
  it('列「{M}月支払金額」「当月請求額」を書いてあるままの文字で残す(引き落としの資金移動を作るときの材料。CSV は残さないため)', async () => {
    await importCsv([{ date: day(3), amount: 1200 }, { date: day(4), amount: '-' }])
    expect(await statementRawCells()).toEqual([
      { month_payment_cell: '1200', billed_cell: '1200' },
      { month_payment_cell: '-', billed_cell: '-' },
    ])
  })
})

describe('取り込みの画面の結果と取り込み済みの一覧(データと照合 §4.10)', () => {
  it('新しい行の行き先(人の支出に紐づけた・未登録の支出にした)と、取り込んだ後の確かめることの数を返す', async () => {
    await saveExpense(day(10), 1200)
    await saveExpense(day(20), 999) // 明細に無い → L3
    const r = await importCsv([
      { date: day(10), amount: 1200 },
      { date: day(11), amount: 500 },
    ])
    expect(r.body).toMatchObject({ rowsNew: 2, linkedToPerson: 1, unregisteredExpenses: 1, reviewCount: 1 })
  })
  it('取り込み先ごとに、取り込んだいちばん新しい請求月と最後に取り込んだ時刻を 1 行ずつ返す(前の請求月を後から取り込んでも新しい方)', async () => {
    await importCsv([{ date: day(10), amount: 1200 }])
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: `${addMonths(prevMonth, -1)}-10`, amount: 700 }], prevMonth)], 'enavi.csv', { type: 'text/csv' }))
    expect((await request('/api/statements', { method: 'POST', headers: auth(), body: form })).status).toBe(201)
    type Latest = { latest: { source: string; billingMonth: string; lastImportedAt: string }[] }
    const body = await (await request('/api/statements', { headers: auth() })).json<Latest>()
    expect(body.latest).toEqual([{ source: 'rakuten_card', billingMonth: thisMonth, lastImportedAt: expect.any(String) }])
    const first = body.latest[0]
    assert(first)
    expect(Date.now() - Date.parse(first.lastImportedAt)).toBeLessThan(60_000)
  })
})

describe('突き合わせを掛け直しても変わらない(M-6)', () => {
  it('紐づいた行・未登録の支出の行・候補が 2 つで止めた行・額 - の行に、同じ日で突き合わせをもう一度掛けても、紐づけと支出は同じ', async () => {
    const linked = await saveExpense(day(10), 1200)
    await saveExpense(day(15), 700)
    await saveExpense(day(15), 700)
    await importCsv([
      { date: day(10), amount: 1200, shop: 'A' },
      { date: day(12), amount: 500, shop: 'B' },
      { date: day(15), amount: 700, shop: 'C' },
      { date: day(16), amount: '-', shop: 'D' },
    ])
    const rows = await statementRows()
    expect(rows.find((r) => r.amount === 1200)).toMatchObject({ expense_id: linked, expense_origin: 'person' })
    expect(rows.find((r) => r.amount === 500)).toMatchObject({ expense_origin: 'statement_purchase' })
    expect(rows.find((r) => r.amount === 700)!.expense_id).toBeNull()
    const before = { rows, expenses: await expenseRows() }
    for (let i = 0; i < 2; i++) {
      await runWrites(...(await withHouseholdDb((db) => transactOk(db, (t) => reconcileStatements(t, matchWindowDays(env), [day(10), day(12), day(15), day(16)])))))
      expect({ rows: await statementRows(), expenses: await expenseRows() }).toEqual(before)
    }
  })
})

describe('読んでから書くまでの割り込み', () => {
  it('突き合わせが未登録の支出を作ると決めた明細データが、書く前にほかの端末で人の支出に紐づいたら、作った支出は同じ tx で消える', async () => {
    await importCsv([{ date: day(12), amount: 1200 }])
    const personId = await saveExpense(day(12), 1200) // 未登録の支出をまとめて人の支出に紐づく
    const [row] = await statementRows()
    expect(row).toMatchObject({ expense_id: personId, expense_origin: 'person' })
    const before = await expenseRows()
    // 人の支出から外れて自由になったと見て読む(候補の人の支出も外す)= 未登録の支出を作る文
    const matching = await withHouseholdDb((db) => transactOk(db, (t) => reconcileStatements(t, matchWindowDays(env), [day(12)], { freedRowIds: [row!.id], excludeExpenseIds: [personId] })))
    expect(matching.some((w) => w.sql.startsWith('INSERT INTO entries'))).toBe(true)
    // 実際には人の支出に紐づいたまま(= ほかの端末が先に紐づけた)で流す
    await runWrites(...matching)
    expect(await expenseRows()).toEqual(before)
    const [after] = await statementRows()
    expect(after).toMatchObject({ expense_id: personId, expense_origin: 'person' })
  })
  it('突き合わせが紐づけると決めた人の支出が、書く前にほかの端末で消されたら、tx ごと断る(何も書かない。表 VR の VR22)', async () => {
    await importCsv([{ date: day(10), amount: 1000 }])
    const [row] = await statementRows()
    expect(row!.expense_origin).toBe('statement_purchase')
    const { id, key } = await saveExpenseWithKey(day(10), 999) // 額が違うので、保存の時点では紐づかない
    // 直した後の値(額 1000)で突き合わせを読んで決める = 未登録の支出の明細データを、この支出に紐づける文
    const matching = await withHouseholdDb((db) => transactOk(db, (t) => reconcileStatements(t, matchWindowDays(env), [day(10)], { expense: { id, occurredOn: day(10), amount: 1000, cardCompatible: true, key, version: null } })))
    expect(matching.some((w) => w.sql.includes("entry_origin = 'person'") && w.binds[0] === key)).toBe(true)
    expect((await request(await deletePathOf(id, token), { method: 'DELETE', headers: auth() })).status).toBe(204)
    // 口では書く前の割り込みを起こせないので、決めた文を消した後に流す
    await expect(runWrites(...matching)).rejects.toThrow('NOT NULL constraint failed: statement_rows.source')
    const [after] = await statementRows()
    expect(after).toMatchObject({ expense_id: row!.expense_id, expense_origin: 'statement_purchase' })
  })
})
