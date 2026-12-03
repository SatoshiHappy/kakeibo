// ホームの口(設計書 §4.5)
import { beforeEach, describe, expect, it } from 'vitest'
import type { SavingsMonth } from '../shared/savings'
import { savings as savingsSummary } from '../worker/domain/savings'
import { dateIn } from '../worker/domain/recurring'
import { addMonths, jstDate } from '../shared/dates'
import { accessToken, atTime, request, serveTestCerts, statementCsv, uploadReceipt } from './helpers'
import { contracts } from '../shared/contracts'
import { addUser, clearTables, seedNonExpense, statementRowsInDb } from './db'

let token: string
let seq = 0
const json = (method: string, body: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const get = async (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })

type Home = {
  month: string
  itemCategories: { itemCategoryId: number; kind: string; amount: number; budget: number | null }[]
  draftCount: number
  reviewCount: number
  stockSoon: { id: number; name: string; quantity: number; forecast: { daysLeft: number } | null }[]
  account: unknown
}
const home = async (month: string) => (await (await get(`/api/home?month=${month}`)).json<Home>())

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'stock_moves', 'stock_items', 'budgets')
})

async function expense(occurredOn: string, itemCategoryId: number, amount: number, paymentMethod = 'household_other') {
  const res = await request(
    '/api/expenses',
    json('POST', {
      clientRequestId: `h-${++seq}`,
      receiptId: null,
      occurredOn,
      storeName: 's',
      paymentMethod,
      items: [{ name: 'x', itemCategoryId, taxRate: null, baseAmount: amount }],
      adjustments: [],
    }),
  )
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}

describe('ホームの口', () => {
  it('月が読めなければ 400', async () => {
    expect((await get('/api/home?month=2026-13')).status).toBe(400)
  })
  it('商品カテゴリごとの額と予算は §4.2 と同じ', async () => {
    await expense('2026-11-03', 1, 1200)
    await request('/api/budgets', json('PUT', { itemCategoryId: 1, fromMonth: '2026-11', amount: 50000 }))
    const h = await home('2026-11')
    expect(h.itemCategories.find((c) => c.itemCategoryId === 1)).toMatchObject({ kind: 'variable', amount: 1200, budget: 50000 })
    const summary = await (await get('/api/summary?month=2026-11')).json<{ itemCategories: unknown[] }>()
    expect(h.itemCategories).toEqual(summary.itemCategories)
  })
  it('下書きの数 = どの支出からも指されないレシート', async () => {
    for (const k of ['a', 'b']) await uploadReceipt(token, `r-${k}-${++seq}`)
    expect((await home('2026-11')).draftCount).toBe(2)
  })
  it('確かめることの数は確かめる一覧の項目の数と同じ', async () => {
    await expense('2026-10-10', 1, 500, 'rakuten_card')
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: '2026-10-12', shop: 'shop', amount: 500 }], '2026-11')], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    const review = await (await get('/api/review')).json<{ items: unknown[] }>()
    expect(review.items).toHaveLength(1)
    expect((await home('2026-11')).reviewCount).toBe(1)
  })
  it('そろそろ買うの品物だけを、予測なし(残り 0)を先に、あと何日の少ない順で返す', async () => {
    const reg = async (name: string, count: number) =>
      (await (await request('/api/stock', json('POST', { name, count }))).json<{ id: number }>()).id
    const empty = await reg('紙', 0) // S1
    const plenty = await reg('洗剤', 5) // S2(まだある)
    // ラップ: 2 日前と 12 日前に使った → ペース 10 日・なくなる日は 2 日前 + 10 日 → あと 8 日(既定の 7 日より後)
    // 知らせる日数を 30 にして、そろそろ買うに入れる
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
    // 13 日前に 2 個で入れ、2 回使って残り 0(口は数が 1 以上のときだけ「使った」を受ける)
    const paced = await atTime(day(13), () => reg('ラップ', 2))
    for (const n of [12, 2]) expect((await atTime(day(n), () => request(`/api/stock/${paced}/use`, json('POST', {})))).status).toBe(201)
    await request(`/api/stock/${paced}`, json('PATCH', { notifyDays: 30 }))
    const soon = (await home('2026-11')).stockSoon
    expect(soon.map((s) => s.id)).toEqual([empty, paced])
    expect(soon[0]).toMatchObject({ name: '紙', quantity: 0, forecast: null })
    expect(soon[1]!.forecast).toMatchObject({ paceDays: 10 })
    expect(soon.map((s) => s.id)).not.toContain(plenty)
  })
})

// へそくり(§4.13・表 P)。今月は口と同じく日本時間で決める
const thisMonth = jstDate().slice(0, 7)
const shift = (n: number) => addMonths(thisMonth, n)
const lastDay = (month: string) => dateIn(month, 31)
const budget = async (itemCategoryId: number, fromMonth: string, amount: number | null) =>
  expect((await request('/api/budgets', json('PUT', { itemCategoryId, fromMonth, amount }))).status).toBe(200)
// 月ごとの予算残の積み上げ(表 P・表 Z)は推移の口が返す(ホームのへそくりは 2026-11-26 から口座の内訳 = 表 AB)
const savingsOf = async () => {
  const trend = await (await get(`/api/summary/trend?from=${shift(-36)}&to=${thisMonth}`)).json<{ savings: SavingsMonth[]; savingsTotal: number }>()
  const s = savingsSummary(trend.savings)
  expect(s.total).toBe(trend.savingsTotal)
  return s
}

describe('へそくりの積み上げ(表 P)', () => {
  it('予算が無ければ累計 0・足した月 0・今月の見込みなし', async () => {
    await expense(`${shift(-1)}-05`, 1, 3000)
    expect(await savingsOf()).toEqual({ total: 0, months: 0, current: null })
  })
  it('P1: 終わった月のへそくりを足し、超えた月は超えた分を引く(固定費・特別費は入れず、予算の無い変動費の商品カテゴリは入れる)', async () => {
    await budget(1, shift(-2), 10000)
    await expense(`${shift(-2)}-03`, 1, 7000) // +3000
    await expense(`${shift(-2)}-04`, 8, 500) // 予算の無い変動費の商品カテゴリ(ホームの「ほか」)→ −500
    await expense(`${shift(-1)}-03`, 1, 12000) // −2000
    await expense(`${shift(-1)}-04`, 4, 80000) // 固定費は入れない
    await expense(`${shift(-1)}-05`, 14, 50000) // 特別費は入れない
    expect(await savingsOf()).toMatchObject({ total: 500, months: 2 })
  })
  it('予算を入れた最初の月は額が NULL でない行のいちばん古い月(それより古い「予算なし」の行と、その月の支出は数えない)', async () => {
    await budget(1, shift(-4), null)
    await expense(`${shift(-4)}-10`, 1, 900)
    await budget(1, shift(-2), 100)
    // 足すのは shift(-2)・shift(-1) の 100 ずつ。shift(-4)・shift(-3) は点にならない(推移のへそくりの点も shift(-2) から)
    expect(await savingsOf()).toMatchObject({ total: 200, months: 2, current: 100 })
    const trend = await (await request(`/api/summary/trend?from=${shift(-5)}&to=${thisMonth}`, { headers: { 'cf-access-jwt-assertion': token } })).json<{ savings: { month: string }[] }>()
    expect(trend.savings.map((m) => m.month)).toEqual([shift(-2), shift(-1), thisMonth])
  })
  it('P1: 月の予算の計は、商品カテゴリごとに from_month がその月以前で最も新しい行の和(1 つを差し替えても、ほかは残る)', async () => {
    await budget(1, shift(-3), 1000)
    await budget(2, shift(-3), 300)
    await budget(1, shift(-2), 2000) // 1 だけ差し替える(2 の 300 は残る)
    await budget(2, shift(-1), null) // 2 は予算なしに
    // 支出が無いので、へそくり = 予算の計: 1300 + 2300 + 2000
    expect(await savingsOf()).toMatchObject({ total: 5600, months: 3, current: 2000 })
  })
  it('P1・P2: 予算の計の境界(0 円の月は足さず、1 円の月は足す。予算を入れる前の月も足さない)', async () => {
    await expense(`${shift(-4)}-10`, 1, 900) // 予算を入れる前の月
    await budget(1, shift(-3), 0)
    await expense(`${shift(-3)}-10`, 1, 100) // 予算の計 0 → 足さない
    await budget(1, shift(-2), 1) // 予算の計 1 円 → 足す(+1)
    await budget(1, shift(-1), null) // 予算なし → 足さない
    await expense(`${shift(-1)}-10`, 1, 400)
    expect(await savingsOf()).toMatchObject({ total: 1, months: 1 })
  })
  it('P1・P3: 前の月の最後の日は累計に、今月の 1 日は今月の見込みに入る', async () => {
    await budget(1, shift(-1), 10000)
    await expense(lastDay(shift(-1)), 1, 4000)
    await expense(`${thisMonth}-01`, 1, 2500)
    expect(await savingsOf()).toEqual({ total: 6000, months: 1, current: 7500 })
  })
  it('P4: 今月の予算の計が 0 なら今月の見込みは null(終わった月の累計は残る)', async () => {
    await budget(1, shift(-1), 10000)
    await budget(1, thisMonth, null)
    await expense(`${thisMonth}-02`, 1, 2500)
    expect(await savingsOf()).toEqual({ total: 10000, months: 1, current: null })
  })
  it('P3・P4: 今月の予算の計の境界(0 円なら見込みは null、1 円なら見込みを出す)', async () => {
    await budget(1, shift(-1), 10000)
    await budget(1, thisMonth, 0)
    await expense(`${thisMonth}-02`, 1, 2500)
    expect((await savingsOf()).current).toBeNull()
    await budget(1, thisMonth, 1)
    expect(await savingsOf()).toEqual({ total: 10000, months: 1, current: -2499 })
  })
  it('P5: 先の月の支出は起きない(支出の口が今日より後の日付を断る)', async () => {
    const res = await request(
      '/api/expenses',
      json('POST', { clientRequestId: `h-${++seq}`, receiptId: null, occurredOn: `${shift(1)}-01`, storeName: 's', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount: 1 }], adjustments: [] }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'future_date' })
  })
  it('表 AB: 今月でない月を見ているときは口座の内訳を返さない(前の月・先の月)', async () => {
    await budget(1, shift(-1), 10000)
    await expense(`${shift(-1)}-03`, 1, 4000)
    expect((await home(shift(-1))).account).toBeNull()
    expect((await home(shift(1))).account).toBeNull()
    expect(await savingsOf()).toMatchObject({ total: 6000, months: 1 })
  })
  it('予算の変わった月はその月の予算で数え、やめた商品カテゴリの前の月の予算は残る', async () => {
    await budget(1, shift(-3), 10000)
    await budget(1, shift(-2), 20000)
    await budget(2, shift(-3), 5000)
    await budget(2, shift(-2), null) // 外食をやめた月から予算なし
    await expense(`${shift(-2)}-03`, 2, 1000) // やめた後の支出も変動費に入る(ホームの「ほか」)
    // 前々々月 15000 − 0 = 15000、前々月 20000 − 1000 = 19000、前の月 20000
    expect(await savingsOf()).toMatchObject({ total: 54000, months: 3 })
  })
})

describe('へそくりと商品カテゴリの種類', () => {
  it('商品カテゴリの種類を変えると、終わった月の累計も今の種類で数え直す(2026-11-21 ユーザー回答)', async () => {
    await budget(1, shift(-2), 10000)
    await budget(2, shift(-2), 5000)
    await expense(`${shift(-2)}-03`, 1, 7000) // 食費 +3000
    await expense(`${shift(-2)}-04`, 2, 1000) // 外食 +4000
    expect(await savingsOf()).toMatchObject({ total: 7000 + 10000 + 5000, months: 2 })
    // 外食を固定費にする(その月から予算なしの行も書く = §4.11)
    expect((await request('/api/item-categories/2', json('PATCH', { kind: 'fixed' }))).status).toBe(200)
    // 外食は予算も支出も数えない: 前々月 10000 − 7000、前の月 10000
    expect(await savingsOf()).toMatchObject({ total: 13000, months: 2 })
  })
})

describe('月を足す(addMonths)', () => {
  it('年をまたいで進む・戻る', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
    expect(addMonths('2026-11', -4)).toBe('2026-07')
    expect(addMonths('2026-11', 0)).toBe('2026-11')
  })
})

describe('表 Z へそくりの累計から引く支出', () => {
  const savingsId = async () => {
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; kind: string }[] }>()
    return Math.min(...itemCategories.filter((c) => c.kind === 'savings').map((c) => c.id))
  }
  it('Z1: 前の月にへそくりから使った分を累計から引く(予算を入れる前の月でも)', async () => {
    const sid = await savingsId()
    await expense(`${shift(-3)}-05`, sid, 2000) // 予算を入れる前の月
    await budget(1, shift(-2), 10000)
    await expense(`${shift(-2)}-03`, 1, 7000) // +3000
    await expense(`${shift(-1)}-08`, sid, 30000)
    // 前々月 +3000、前の月 +10000、引く 32000
    expect(await savingsOf()).toMatchObject({ total: 3000 + 10000 - 32000, months: 2 })
  })
  it('Z2: 今月にへそくりから使った分も月の終わりを待たずに引き、今月の見込み(変動費)には入れない', async () => {
    const sid = await savingsId()
    await budget(1, shift(-1), 10000)
    await expense(`${thisMonth}-01`, sid, 4000)
    await expense(`${thisMonth}-01`, 1, 1000)
    expect(await savingsOf()).toEqual({ total: 10000 - 4000, months: 1, current: 9000 })
  })
  it('§4.13: 予算が無くても、へそくりから使えば累計は負になる(推移の累計)', async () => {
    await expense(`${thisMonth}-01`, await savingsId(), 4000)
    expect(await savingsOf()).toEqual({ total: -4000, months: 0, current: null })
  })
  it('Z2: 返品(負の額)は引いた分を戻す', async () => {
    const sid = await savingsId()
    await expense(`${thisMonth}-01`, sid, 4000)
    await expense(`${thisMonth}-02`, sid, -1500)
    expect((await savingsOf()).total).toBe(-2500)
  })
  it('Z3: 先の月の支出は起きない(支出の口が今日より後の日付を断る)', async () => {
    const res = await request(
      '/api/expenses',
      json('POST', { clientRequestId: `h-${++seq}`, receiptId: null, occurredOn: `${shift(1)}-01`, storeName: 's', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: 'x', itemCategoryId: await savingsId(), taxRate: null, baseAmount: 1 }], adjustments: [] }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'future_date' })
  })
  it('Z4: 固定費・特別費の支出は引かない(変動費は表 P で数える)', async () => {
    await budget(1, shift(-1), 10000)
    await expense(`${shift(-1)}-03`, 4, 80000) // 固定費
    await expense(`${thisMonth}-01`, 14, 50000) // 特別費
    expect(await savingsOf()).toEqual({ total: 10000, months: 1, current: 10000 })
  })
  it('へそくりからの商品カテゴリは予算を持てない(表 M の monthly でない = 409)', async () => {
    const res = await request('/api/budgets', json('PUT', { itemCategoryId: await savingsId(), fromMonth: thisMonth, amount: 1000 }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'budget_not_variable' })
  })
  it('ホームの応答はへそくりからの商品カテゴリの額を返し、予算は持たない(行・合計から外すのは画面 = 表 H の H2 の単体テスト)', async () => {
    await expense(`${thisMonth}-01`, await savingsId(), 4000)
    const h = await home(thisMonth)
    expect(h.itemCategories.find((c) => c.kind === 'savings')).toMatchObject({ amount: 4000, budget: null })
  })
})

describe('推移のへそくり(§4.1・表 I の元)', () => {
  const trendOf = async (from: string, to: string) => (await (await get(`/api/summary/trend?from=${from}&to=${to}`)).json<{ savings: SavingsMonth[]; savingsTotal: number }>())
  const savingsId = async () => {
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; kind: string }[] }>()
    return Math.min(...itemCategories.filter((c) => c.kind === 'savings').map((c) => c.id))
  }
  it('月ごとのへそくりと累計。期間の前の分も累計に入り、今月は見込み。累計の題はホームの累計と同じ', async () => {
    await budget(1, shift(-3), 10000)
    await expense(`${shift(-3)}-03`, 1, 8000) // +2000(期間の前)
    await expense(`${shift(-2)}-03`, 1, 12000) // −2000
    await expense(`${shift(-1)}-03`, await savingsId(), 5000) // 前の月: +10000、へそくりから −5000
    await expense(`${thisMonth}-01`, 1, 4000) // 今月の見込み +6000
    const t = await trendOf(shift(-2), thisMonth)
    expect(t.savings).toEqual([
      { month: shift(-2), budget: 10000, spent: 12000, saved: -2000, withdrawn: 0, cumulative: 0, estimated: false },
      { month: shift(-1), budget: 10000, spent: 0, saved: 10000, withdrawn: 5000, cumulative: 5000, estimated: false },
      { month: thisMonth, budget: 10000, spent: 4000, saved: 6000, withdrawn: 0, cumulative: 11000, estimated: true },
    ])
    expect(t.savingsTotal).toBe(5000)
    expect(t.savingsTotal).toBe((await savingsOf()).total)
  })
  it('数え始めより前の月は点を返さない。予算の計が 0 の月は saved が null で累計は動かない', async () => {
    await budget(1, shift(-1), 0)
    await budget(1, thisMonth, 3000)
    const t = await trendOf(shift(-3), thisMonth)
    expect(t.savings).toEqual([
      { month: shift(-1), budget: 0, spent: 0, saved: null, withdrawn: 0, cumulative: 0, estimated: false },
      { month: thisMonth, budget: 3000, spent: 0, saved: 3000, withdrawn: 0, cumulative: 3000, estimated: true },
    ])
  })
  it('予算もへそくりから使った支出も無ければ点は無い', async () => {
    expect((await trendOf(shift(-2), thisMonth)).savings).toEqual([])
  })
  it('今月のへそくりから使った分は、ホームの累計と今月の見込みの点の両方から引く', async () => {
    await budget(1, shift(-1), 10000)
    await expense(`${thisMonth}-01`, await savingsId(), 3000)
    const t = await trendOf(shift(-1), thisMonth)
    expect(t.savings.map((m) => m.cumulative)).toEqual([10000, 10000 - 3000 + 10000])
    expect(t.savingsTotal).toBe(7000)
    expect(await savingsOf()).toEqual({ total: 7000, months: 1, current: 10000 })
  })
  it('へそくりからの返品が上回った月は withdrawn が負で、累計は増える', async () => {
    const sid = await savingsId()
    await expense(`${shift(-1)}-03`, sid, 5000)
    await expense(`${thisMonth}-02`, sid, -2000)
    const t = await trendOf(shift(-1), thisMonth)
    expect(t.savings.map((m) => [m.withdrawn, m.cumulative])).toEqual([[5000, -5000], [-2000, -3000]])
    expect(t.savingsTotal).toBe(-3000)
  })
})

describe('収入・資金移動を入れても支出の読みは変わらない(基盤 §8.4 の E7)', () => {
  it('収入と資金移動を 1 件ずつ入れても、契約の全部の GET の API が同じ応答を返す(収入の API を足す前の守り。C-6)', async () => {
    await budget(1, shift(-1), 10000)
    const card = await expense(`${shift(-1)}-03`, 1, 7000, 'rakuten_card')
    await expense(`${thisMonth}-01`, 1, 2000)
    const receipt = await uploadReceipt(token, `e7-r-${++seq}`)
    // 資金移動と同じ日・同じ額の明細データ(要確認の候補を探す読みに、資金移動が混ざれば出る)
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: `${shift(-1)}-05`, shop: 'shop', amount: 50000 }], thisMonth)], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    const row = (await statementRowsInDb()).find((r) => r.amount === 50000)!
    // 契約の GET の API ごとに読むパス(全部の API を載せる。足した API が漏れれば落ちる)。画像は JPEG の本体で入出金を読まないので外す
    const paths: Record<string, string[]> = {
      'GET /api/me': ['/api/me'],
      'GET /api/home': [`/api/home?month=${thisMonth}`, `/api/home?month=${shift(-1)}`],
      'GET /api/expense-form': ['/api/expense-form', `/api/expense-form?expense=${card}`, `/api/expense-form?receipt=${receipt}`],
      'GET /api/expenses': [`/api/expenses?month=${thisMonth}`, `/api/expenses?month=${shift(-1)}`],
      'GET /api/expenses/:id': [`/api/expenses/${card}`],
      'GET /api/payment-methods': ['/api/payment-methods'],
      'GET /api/item-categories': ['/api/item-categories'],
      'GET /api/prefs': [`/api/prefs?month=${thisMonth}`],
      'GET /api/summary': [`/api/summary?month=${thisMonth}`, `/api/summary?month=${shift(-1)}`],
      'GET /api/summary/totals': ['/api/summary/totals', `/api/summary/totals?year=${thisMonth.slice(0, 4)}`],
      'GET /api/summary/trend': [`/api/summary/trend?from=${shift(-1)}&to=${thisMonth}`],
      'GET /api/stock': ['/api/stock'],
      'GET /api/push/key': ['/api/push/key'],
      'GET /api/recurring': ['/api/recurring'],
      'GET /api/contributions': ['/api/contributions'],
      'GET /api/review': ['/api/review'],
      'GET /api/review/search': [`/api/review/search?statementRow=${row.id}`, `/api/review/search?expense=${card}`],
      'GET /api/receipts': ['/api/receipts'],
      'GET /api/receipts/:id': [`/api/receipts/${receipt}`],
      'GET /api/statements': ['/api/statements'],
    }
    // 支出を読まない口(レシートの写真・振込のお祝いの写真・開いている画面への知らせの WebSocket)だけを名前で除く(口を足したら、ここに足すか paths に足すかを決める)
    const notReadingEntries = ['GET /api/receipts/:id/images/:position', 'GET /api/celebration/photo', 'GET /api/live']
    expect(notReadingEntries.filter((k) => !(k in contracts)), '除く口の名前が契約に無い').toEqual([])
    const getKeys = Object.keys(contracts).filter((k) => k.startsWith('GET ') && !notReadingEntries.includes(k))
    expect(Object.keys(paths).sort()).toEqual(getKeys.sort())
    const read = async () =>
      Promise.all(
        Object.values(paths).flat().map(async (p) => {
          const res = await get(p)
          return { p, status: res.status, body: await res.json() }
        }),
      )
    const before = await read()
    expect(before.filter((r) => r.status !== 200)).toEqual([])
    const income = await seedNonExpense('income', `${thisMonth}-01`, 2000, 'e7-income')
    const transfer = await seedNonExpense('transfer', `${shift(-1)}-05`, 50000, 'e7-transfer')
    // どの支出より前の年の収入(総計の「最初の年」に混ざれば出る)
    const old = await seedNonExpense('income', `${Number(thisMonth.slice(0, 4)) - 1}-01-15`, 1000, 'e7-income-old')
    expect(await read()).toEqual(before)
    // 支出の id で読む API は、収入・資金移動の id を支出として出さない
    for (const id of [income, transfer, old]) {
      for (const p of [`/api/expenses/${id}`, `/api/expense-form?expense=${id}`, `/api/review/search?expense=${id}`]) expect((await get(p)).status, p).toBe(404)
    }
  })
})
