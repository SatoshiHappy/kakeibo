// 口座の内訳(表 AB)と残高の更新(表 AD)を口で確かめる。正本: docs/設計/データと照合.md §4.17・表 AB・表 AD
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addUser, clearTables } from './db'
import { accessToken, atTime, request, serveTestCerts } from './helpers'

let alice: string
let bob: string
let seq = 0
/** 今日 = 2026-12-10(日本時間の昼) */
const T = '2026-12-10T03:00:00Z'
const send = (token: string, method: string, path: string, body?: unknown) =>
  request(path, {
    method,
    headers: { 'cf-access-jwt-assertion': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
// 証明の期限(1 時間)はその時刻で作り直す(偽の時計の中で口を呼ぶ)
const at = <R>(fn: () => Promise<R>, when = T) =>
  atTime(when, async () => {
    alice = await accessToken()
    bob = await accessToken({ email: 'bob@example.com' })
    return fn()
  })
const ok = async (res: Promise<Response>) => {
  const r = await res
  expect(r.status, await r.clone().text()).toBeLessThan(300)
  return r
}
type Account = {
  balance: { recordedOn: string; amount: number }
  bankNow: number
  cardUnbilled: number
  receivable: number
  available: number
  wedding: number
  reserved: number
  thisMonth: number
  hesokuri: number
  weddingShortage: number
}
const accountOf = () => at(async () => (await (await send(alice, 'GET', '/api/home?month=2026-12')).json<{ account: Account | null }>()).account)
const expense = (occurredOn: string, itemCategoryId: number, amount: number, paymentMethod: string, when = T) =>
  at(
    () =>
      ok(
        send(alice, 'POST', '/api/expenses', {
          clientRequestId: `acct-${++seq}`,
          receiptId: null,
          occurredOn,
          storeName: '店',
          paymentMethod,
          fromAssetId: null,
          items: [{ name: 'x', itemCategoryId, taxRate: null, baseAmount: amount }],
          adjustments: [],
        }),
      ),
    when,
  )
const balance = (recordedOn: string, amount: number) => at(() => send(alice, 'POST', '/api/account/balance', { recordedOn, amount }))
const me = async (token: string) => (await (await send(token, 'GET', '/api/me')).json<{ id: number }>()).id

beforeAll(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  await addUser('bob@example.com', 'ボブ')
})
beforeEach(async () => {
  await clearTables('entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'recurring_entries', 'budgets', 'contribution_payments', 'contribution_amounts', 'wedding_fund_amounts', 'asset_balances')
  // 繰り越す・種類は前のテストの値を戻す
  await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: false })))
  await at(() => ok(send(alice, 'PATCH', '/api/item-categories/16', { kind: 'extra' })))
})

describe('表 AD 残高の更新', () => {
  it('AB1: 残高を入れていなければ内訳を返さない', async () => {
    expect(await accountOf()).toBeNull()
  })
  it('AD1・AD2: 今日までの日の残高を入れる。今日より後の日は 400 future_date・負・形の誤りは 400 invalid_body。最も新しい日の行(同じ日なら後に入れた行)を使う', async () => {
    expect(await (await balance('2026-12-11', 1)).json()).toEqual({ error: 'future_date' })
    expect((await balance('2026-12-10', -1)).status).toBe(400)
    expect((await balance('2026-02-30', 1)).status).toBe(400)
    expect((await balance('2026-12-10', 1)).status).toBe(200)
    expect((await balance('2026-12-10', 2)).status).toBe(200)
    // 前の日を後から入れても、最も新しい日の行を使う
    expect((await balance('2026-12-09', 3)).status).toBe(200)
    expect((await accountOf())!.balance).toEqual({ recordedOn: '2026-12-10', amount: 2 })
  })
})

describe('表 AB 口座の内訳', () => {
  it('使える家計のお金・結婚資金・取り置き・今月の分・へそくり(口座・カード・振込・上乗せ・繰り越し・固定費の待ちを通す)', async () => {
    const a = await me(alice)
    const b = await me(bob)
    await at(() => ok(send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: '2026-11', contribution: 180000 })))
    await at(() => ok(send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: '2026-11', contribution: 120000 })))
    // アリスは 11 月分を 11/26 に振り込んだ(残高の日より前 = 残高に入っている)
    await at(() => ok(send(alice, 'POST', `/api/contributions/${a}/payments`, { month: '2026-11', paid: 180000 })), '2026-11-26T03:00:00Z')
    await at(() => ok(send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 75000 })))
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 1, fromMonth: '2026-11', amount: 50000 })))
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2026-11', amount: 25000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/16', { kind: 'wedding' })))
    await balance('2026-12-01', 400000)
    await expense('2026-11-15', 5, 8000, 'rakuten_card') // 12 月の請求 = 12/27 に引き落とし(まだ)。取り置き 25,000 × 2 − 8,000
    await expense('2026-12-05', 1, 3000, 'rakuten_card') // 1 月の請求(まだ)。今月の分 50,000 − 3,000
    await expense('2026-12-03', 1, 2000, 'household_other') // 残高の日の後に口座から出た
    await expense('2026-12-01', 1, 1000, 'household_other') // 残高の日の分は残高に入っている(今月の分からは引く)
    await expense('2026-10-20', 1, 5000, 'rakuten_card') // 11/27 に引き落とし済み(残高に入っている)
    await expense('2026-12-02', 14, 10000, 'rakuten_card') // 特別費: 引き落とし待ち・振込に 6,000 + 4,000 を上乗せ
    await expense('2026-12-04', 16, 20000, 'rakuten_card') // 結婚資金から
    // 家賃の繰り返し入力(12/27。今月これから出る固定費)
    await at(() =>
      ok(send(alice, 'POST', '/api/recurring', { clientRequestId: `acct-r-${++seq}`, name: '家賃', itemCategoryId: 4, amount: 100000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27 })),
    )
    const acct = await accountOf()
    // 振込の待ち: アリス 12 月分 186,000(上乗せ 6,000)・ボブ 11 月分 124,000(上乗せ 4,000)と 12 月分 120,000
    expect(acct).toEqual({
      balance: { recordedOn: '2026-12-01', amount: 400000 },
      bankNow: 398000,
      cardUnbilled: 41000,
      receivable: 430000,
      available: 787000,
      wedding: 55000,
      reserved: 42000,
      thisMonth: 144000,
      hesokuri: 546000,
      weddingShortage: 0,
    })
    // 振り込んで記録しても、口座に入った分だけ振込の待ちが減り、へそくりは変わらない
    await at(() => ok(send(alice, 'POST', `/api/contributions/${b}/payments`, { month: '2026-11', paid: 124000 })))
    const after = await accountOf()
    expect(after).toMatchObject({ bankNow: 398000 + 124000, receivable: 430000 - 124000, hesokuri: 546000 })
  })
  it('AB4: 使える家計のお金が結婚資金に 1 円足りなければ 1、ちょうどなら 0。へそくりは −1 と 0', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 75000 })))
    await balance('2026-12-10', 74999)
    expect(await accountOf()).toMatchObject({ available: 74999, wedding: 75000, weddingShortage: 1, hesokuri: -1 })
    await balance('2026-12-10', 75000)
    expect(await accountOf()).toMatchObject({ weddingShortage: 0, hesokuri: 0 })
    await balance('2026-12-10', 75001)
    expect(await accountOf()).toMatchObject({ weddingShortage: 0, hesokuri: 1 })
  })
  it('カードの引き落としは請求月の 27 日: 27 日の前の日は引き落とし待ち、27 日は口座から出た', async () => {
    await balance('2026-12-01', 100000)
    await expense('2026-11-15', 1, 8000, 'rakuten_card', '2026-12-26T03:00:00Z')
    const on = (day: string) => at(async () => (await (await send(alice, 'GET', '/api/home?month=2026-12')).json<{ account: Account }>()).account, `2026-12-${day}T03:00:00Z`)
    expect(await on('26')).toMatchObject({ bankNow: 100000, cardUnbilled: 8000 })
    expect(await on('27')).toMatchObject({ bankNow: 92000, cardUnbilled: 0 })
  })
  it('今月の分は繰り越さない変動費の予算の計 − 支出の計(合計)。超えたら 0 で、超えた分はその時点でへそくりから減る(差 −1・0・1)', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 1, fromMonth: '2026-12', amount: 50000 })))
    await balance('2026-12-01', 200000)
    await expense('2026-12-02', 1, 49999, 'household_other')
    expect(await accountOf()).toMatchObject({ thisMonth: 1, hesokuri: 200000 - 49999 - 1 })
    // 予算の無い変動費(交通)も合計の支出に入る
    await expense('2026-12-03', 7, 1, 'household_other')
    expect(await accountOf()).toMatchObject({ thisMonth: 0, hesokuri: 150000 })
    await expense('2026-12-04', 1, 1, 'household_other')
    expect(await accountOf()).toMatchObject({ thisMonth: 0, hesokuri: 149999 })
  })
  it('取り置きは今月から始まる予算を数える(最初の月が今月 = 数える)', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2026-12', amount: 10000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await balance('2026-12-01', 100000)
    expect(await accountOf()).toMatchObject({ reserved: 10000, hesokuri: 90000 })
  })
  it('取り置きは今月までの予算だけ: 先の月にだけ予算を入れた繰り越す商品カテゴリは 0', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2027-01', amount: 10000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await balance('2026-12-01', 100000)
    expect(await accountOf()).toMatchObject({ reserved: 0, hesokuri: 100000 })
  })
  it('今月これから出る固定費は次の日が (残高の日, 月末]: 残高の日の翌日(判定の前の今日)・月末は入れ、残高の日・来月 1 日は入れない', async () => {
    const rec = (amount: number, dayOfMonth: number, nextOn: string | null) =>
      at(() => ok(send(alice, 'POST', '/api/recurring', { clientRequestId: `acct-r-${++seq}`, name: '固定', itemCategoryId: 4, amount, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth, nextOn })))
    await rec(1000, 10, null) // 次の日 = 今日 12/10(毎日の判定がまだ作っていない)
    await rec(100, 31, '2026-12-31') // 月末
    await rec(10, 1, '2027-01-01') // 来月 1 日
    await balance('2026-12-09', 100000)
    expect(await accountOf()).toMatchObject({ thisMonth: 1100 })
    // 今日の残高を入れると、今日の分は残高に入っているとみなす
    await balance('2026-12-10', 100000)
    expect(await accountOf()).toMatchObject({ thisMonth: 100 })
  })
})
