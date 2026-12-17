// 口座の内訳(表 AB)と残高の更新(表 AD)を口で確かめる。正本: docs/設計/データと照合.md §4.17・表 AB・表 AD
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addUser, clearTables, seedBareHouseholdBalance } from './db'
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
  emergency: number
  wedding: number
  fixed: number
  cardUnbilled: number
  receivable: number
  reserved: number
  budgetRest: number
  hesokuri: number
  weddingShortage: number
}
const accountOf = (when = T) => at(async () => (await (await send(alice, 'GET', `/api/home?month=${when.slice(0, 7)}`)).json<{ account: Account | null }>()).account, when)
const expense = (occurredOn: string, itemCategoryId: number, amount: number, paymentMethod: string, when = T, burden = 'household') =>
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
          items: [{ name: 'x', itemCategoryId, burden, burdenUserId: null, taxRate: null, baseAmount: amount }],
          adjustments: [],
        }),
      ),
    when,
  )
const balance = (amount: number, when = T) => at(() => send(alice, 'POST', '/api/account/balance', { amount }), when)
// 証明はテストの時刻で作るので、実時間で期限が切れないよう偽の時計の中で読む
const me = (who: 'alice' | 'bob') => at(async () => (await (await send(who === 'alice' ? alice : bob, 'GET', '/api/me')).json<{ id: number }>()).id)

beforeAll(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  await addUser('bob@example.com', 'ボブ')
})
beforeEach(async () => {
  await clearTables('entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'recurring_entries', 'budgets', 'contribution_payments', 'contribution_amounts', 'wedding_fund_amounts', 'account_snapshots', 'asset_balances', 'emergency_fund')
  // 繰り越すは前のテストの値を戻す
  await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: false })))
})

describe('表 AD 残高の更新', () => {
  it('AB1: 残高を入れていなければ内訳を返さない。内訳の無い残高の行(移行 0015 の前)も使わない', async () => {
    expect(await accountOf()).toBeNull()
    await seedBareHouseholdBalance('2026-12-10', 470000)
    expect(await accountOf()).toBeNull()
  })
  it('AD1: 今日の残高を入れて内訳を固める。負・小数・上限超え・日の欄は 400 invalid_body。同じ日に入れ直すと後の行を使う', async () => {
    expect((await balance(-1)).status).toBe(400)
    expect((await balance(1.5)).status).toBe(400)
    expect((await balance(10_000_000_001)).status).toBe(400)
    expect((await at(() => send(alice, 'POST', '/api/account/balance', { recordedOn: '2026-12-10', amount: 1 }))).status).toBe(400)
    expect((await balance(10_000_000_000)).status).toBe(200)
    expect((await balance(2)).status).toBe(200)
    expect((await accountOf())!.balance).toEqual({ recordedOn: '2026-12-10', amount: 2 })
  })
})

describe('表 AB 口座の内訳', () => {
  it('口座残高 − 結婚資金 − 固定費 − 今月の支出 + 振込予定 − 取り置き − 残り予算 = へそくり。引き落とし前のカードの特別費は今月の支出から全部除き、まだの上乗せは振込予定からも除く。結婚資金は月の額の計だけ', async () => {
    const a = await me('alice')
    const b = await me('bob')
    await at(() => ok(send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: '2026-11', contribution: 180000 })))
    await at(() => ok(send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: '2026-11', contribution: 120000 })))
    // アリスは 11 月分を 11/26 に振り込んだ
    await at(() => ok(send(alice, 'POST', `/api/contributions/${a}/payments`, { month: '2026-11', paid: 180000 })), '2026-11-26T03:00:00Z')
    await at(() => ok(send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 75000 })))
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 1, fromMonth: '2026-11', amount: 50000 })))
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2026-11', amount: 25000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await expense('2026-11-15', 5, 8000, 'rakuten_card') // 12 月の請求 = 12/27 に引き落とし(まだ)。取り置き 25,000 × 2 − 8,000
    await expense('2026-12-05', 1, 3000, 'rakuten_card') // 1 月の請求(まだ)
    await expense('2026-12-03', 1, 2000, 'household_other') // 口座から出た(残高に入っている)
    await expense('2026-10-20', 1, 5000, 'rakuten_card') // 11/27 に引き落とし済み(残高に入っている)
    await expense('2026-12-02', 14, 10000, 'rakuten_card', T, 'extra') // 負担が特別費: 振込に 6,000 + 4,000 を上乗せ
    // 家賃の固定費入力(12/27。固定費)
    await at(() =>
      ok(send(alice, 'POST', '/api/recurring', { clientRequestId: `acct-r-${++seq}`, name: '家賃', itemCategoryId: 4, amount: 100000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27 })),
    )
    await ok(balance(400000))
    // まだ入っていない振込: アリス 12 月分 186,000(上乗せ 6,000)・ボブ 11 月分 124,000(上乗せ 4,000)と 12 月分 120,000 = 430,000。引き落とし前のカードの特別費 10,000 を除く
    expect(await accountOf()).toEqual({
      balance: { recordedOn: '2026-12-10', amount: 400000 },
      emergency: 0,
      wedding: 75000,
      fixed: 100000,
      cardUnbilled: 8000 + 3000,
      receivable: 420000,
      reserved: 42000,
      budgetRest: 50000 - 3000 - 2000,
      hesokuri: 547000,
      weddingShortage: 0,
    })
    // 次に残高を入れるまで、記録しても数字は変わらない(月 1 回で固める)
    // ボブの記録は特別費を入れた後(同じ秒は記録の後に入れたとみなす = 表 TR の境)
    await at(() => ok(send(alice, 'POST', `/api/contributions/${b}/payments`, { month: '2026-11', paid: 124000 })), '2026-12-10T03:01:00Z')
    await expense('2026-12-06', 1, 9000, 'rakuten_card')
    expect(await accountOf()).toMatchObject({ receivable: 420000, cardUnbilled: 11000, budgetRest: 45000 })
    // 振込が入った残高を入れ直すと、口座残高と振込予定が同じ額だけ動く(使った 9,000 は今月の支出と残り予算で打ち消す)。
    // 特別費は全部を今月の支出から除く。振込予定から除くのはまだのアリスの上乗せ 6,000 だけ(ボブの 4,000 は振り込み済みで口座にあり、
    // 引き落としで減るのを数えないので、へそくりがその分多く出る = §4.17 の代償)
    await ok(balance(524000, '2026-12-10T03:02:00Z'))
    expect(await accountOf('2026-12-10T03:02:00Z')).toMatchObject({ receivable: 430000 - 124000 - 6000, cardUnbilled: 8000 + 3000 + 9000, budgetRest: 36000, hesokuri: 547000 + 4000 })
  })
  it('AB2: もしもの時のお金は残高を入れたときの額で口座残高から先に引く(後で変えても、次に残高を入れるまで変わらない)', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/contributions/emergency-fund', { amount: 200000 })))
    await balance(500000)
    expect(await accountOf()).toMatchObject({ emergency: 200000, hesokuri: 300000 })
    await at(() => ok(send(alice, 'PUT', '/api/contributions/emergency-fund', { amount: 100000 })))
    expect(await accountOf()).toMatchObject({ emergency: 200000, hesokuri: 300000 })
    await balance(500000)
    expect(await accountOf()).toMatchObject({ emergency: 100000, hesokuri: 400000 })
  })
  it('AB4: 口座残高が結婚資金に 1 円足りなければ 1、ちょうどなら 0。へそくりは −1・0・1', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 75000 })))
    await balance(74999)
    expect(await accountOf()).toMatchObject({ wedding: 75000, weddingShortage: 1, hesokuri: -1 })
    await balance(75000)
    expect(await accountOf()).toMatchObject({ weddingShortage: 0, hesokuri: 0 })
    await balance(75001)
    expect(await accountOf()).toMatchObject({ weddingShortage: 0, hesokuri: 1 })
  })
  it('カードの引き落としは請求月の 27 日(12/27 は日曜なので 12/28): 28 日までに入れると今月の支出、29 日に入れると引き落とし済み(残高に入っている)', async () => {
    await expense('2026-11-15', 1, 8000, 'rakuten_card', '2026-12-26T03:00:00Z')
    await balance(100000, '2026-12-28T03:00:00Z')
    expect(await accountOf('2026-12-28T03:00:00Z')).toMatchObject({ cardUnbilled: 8000 })
    await balance(100000, '2026-12-29T03:00:00Z')
    expect(await accountOf('2026-12-29T03:00:00Z')).toMatchObject({ cardUnbilled: 0 })
  })
  it('先月の請求月も読む: 2027-02 の請求(2/27 は土曜なので 3/1)は、3/1 に入れると今月の支出、3/2 に入れると済んだ', async () => {
    await expense('2027-01-15', 1, 8000, 'rakuten_card', '2027-02-10T03:00:00Z')
    await balance(100000, '2027-03-01T03:00:00Z')
    expect(await accountOf('2027-03-01T03:00:00Z')).toMatchObject({ cardUnbilled: 8000 })
    await balance(100000, '2027-03-02T03:00:00Z')
    expect(await accountOf('2027-03-02T03:00:00Z')).toMatchObject({ cardUnbilled: 0 })
  })
  it('残り予算は繰り越さない変動費の予算の計 − 支出の計(合計)。超えたら 0 で、超えた分はへそくりから減る(差 −1・0・1)', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 1, fromMonth: '2026-12', amount: 50000 })))
    await expense('2026-12-02', 1, 49999, 'household_other')
    await balance(200000)
    expect(await accountOf()).toMatchObject({ budgetRest: 1, hesokuri: 199999 })
    // 予算の無い変動費(交通)も合計の支出に入る
    await expense('2026-12-03', 7, 1, 'household_other')
    await balance(200000)
    expect(await accountOf()).toMatchObject({ budgetRest: 0, hesokuri: 200000 })
    await expense('2026-12-04', 1, 1, 'household_other')
    await balance(200000)
    expect(await accountOf()).toMatchObject({ budgetRest: 0, hesokuri: 200000 })
  })
  it('取り置きは今月から始まる予算を数える(最初の月が今月 = 数える)', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2026-12', amount: 10000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await balance(100000)
    expect(await accountOf()).toMatchObject({ reserved: 10000, hesokuri: 90000 })
  })
  it('取り置きは今月までの予算だけ: 先の月にだけ予算を入れた繰り越す商品カテゴリは 0', async () => {
    await at(() => ok(send(alice, 'PUT', '/api/budgets', { itemCategoryId: 5, fromMonth: '2027-01', amount: 10000 })))
    await at(() => ok(send(alice, 'PATCH', '/api/item-categories/5', { carriesOver: true })))
    await balance(100000)
    expect(await accountOf()).toMatchObject({ reserved: 0, hesokuri: 100000 })
  })
  it('固定費は次の日が月末以前のまだ作っていない固定費入力: 先月の末(判定の遅れ)・今日(毎日の判定の前)・翌日・月末は入れ、来月 1 日は入れない', async () => {
    const rec = (amount: number, dayOfMonth: number, nextOn: string | null, when = T) =>
      at(() => ok(send(alice, 'POST', '/api/recurring', { clientRequestId: `acct-r-${++seq}`, name: '固定', itemCategoryId: 4, amount, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth, nextOn })), when)
    await rec(1000, 10, null) // 次の日 = 今日 12/10(毎日の判定がまだ作っていない)
    await rec(100, 11, '2026-12-11') // 翌日
    await rec(10, 31, '2026-12-31') // 月末
    await rec(1, 1, '2027-01-01') // 来月 1 日
    await rec(10000, 30, '2026-11-30', '2026-11-20T03:00:00Z') // 先月の末(毎日の判定が月をまたいで遅れ、まだ作っていない)
    // 負担が家計費でない固定費入力は、固定費の商品カテゴリでも固定費に数えない(区分 = 表 BD。作る商品は特別費になる)
    await at(() => ok(send(alice, 'POST', '/api/recurring', { clientRequestId: `acct-r-${++seq}`, name: '年払い', itemCategoryId: 4, burden: 'extra', amount: 100000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 10, nextOn: null })), T)
    await balance(100000)
    expect(await accountOf()).toMatchObject({ fixed: 11110 })
  })
})
