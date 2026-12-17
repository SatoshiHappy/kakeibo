// 支払元(表 PF)・振込の画面(表 TR)・振込の記録の口(表 TD)を口で確かめる。正本: docs/設計/データと照合.md
import { env } from 'cloudflare:test'
import { assert, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addUser, clearTables, countRows, seedExtraSettlement } from './db'
import { CELEBRATION_PHOTO_KEY } from '../worker/routes/celebration'
import { addMonths, jstDate } from '../shared/dates'
import { accessToken, atTime, request, serveTestCerts, statementCsv, versionOf } from './helpers'

const thisMonth = jstDate().slice(0, 7)
const [y, m] = thisMonth.split('-').map(Number) as [number, number]
const prevDay = `${new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)}-10`
/** 今から n 分後(トークンの期限 1 時間の内。振込の記録と立て替えの時刻の前後を作る) */
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000)

let alice: string
let bob: string
let seq = 0
const send = (token: string, method: string, path: string, body?: unknown) =>
  request(path, {
    method,
    headers: { 'cf-access-jwt-assertion': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
type Options = { paidFrom: { paymentMethod: string; fromAssetId: number | null; label: string }[]; wallets: { id: number; name: string }[] }
type Members = {
  members: {
    userId: number
    name: string
    contribution: number | null
    amounts: { fromMonth: string; amount: number | null }[]
    next: { month: string; amount: number; carried: number; advanceChange: number; extraChange: number; personalChange: number; advances: { expenseId: number; amount: number }[]; extras: { expenseId: number; amount: number; share: number; personal: boolean }[] } | null
    payments: {
      month: string
      due: number
      paid: number
      createdAt: string
      carried: number
      advanceChange: number
      extraChange: number
      personalChange: number
      expected: number
      advances: { expenseId: number; amount: number }[]
      extras: { expenseId: number; amount: number; share: number; personal: boolean }[]
    }[]
  }[]
}
/** 負担額の履歴の行を今月から入れる(記録が無ければ次の月 = 今月) */
const START = thisMonth
const me = async (token: string) => (await (await send(token, 'GET', '/api/me')).json<{ id: number; displayName: string }>())
const options = async (token: string) => (await (await send(token, 'GET', '/api/expense-form')).json<Options>())
const walletOf = async (token: string) => {
  const name = (await me(token)).displayName
  return (await options(token)).wallets.find((w) => w.name === `${name}の財布`)!.id
}
const expenseBody = (paymentMethod: string, fromAssetId: number | null | undefined, amount = 1000, occurredOn = '2026-11-10', itemCategoryId = 1, burden = 'household', burdenUserId: number | null = null) => ({
  clientRequestId: `pf-${++seq}`,
  receiptId: null,
  occurredOn,
  storeName: '店',
  paymentMethod,
  ...(fromAssetId === undefined ? {} : { fromAssetId }),
  items: [{ name: 'x', itemCategoryId, burden, burdenUserId, taxRate: null, baseAmount: amount }],
  adjustments: [],
})
/** 初めの商品カテゴリ「旅行」(移行 0001。0023 から変動費。特別費は負担で選ぶ = 表 BD) */
const TRAVEL = 14
const create = (token: string, body: unknown) => send(token, 'POST', '/api/expenses', body)
const createId = async (token: string, body: unknown) => {
  const res = await create(token, body)
  expect(res.status).toBe(201)
  return (await res.json<{ id: number }>()).id
}
const putBody = async (id: number, paymentMethod: string, fromAssetId: number | null, amount = 1000) => ({
  baseUpdatedAt: await versionOf(id, alice),
  occurredOn: '2026-11-10',
  storeName: '店',
  paymentMethod,
  fromAssetId,
  items: [{ name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: amount }],
  adjustments: [],
})
const members = async () => (await (await send(alice, 'GET', '/api/contributions')).json<Members>()).members
const memberOf = async (userId: number) => (await members()).find((m) => m.userId === userId)!

beforeAll(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  await addUser('bob@example.com', 'ボブ')
  alice = await accessToken()
  bob = await accessToken({ email: 'bob@example.com' })
})
beforeEach(async () => {
  await clearTables('match_rejections', 'entries', 'statement_rows', 'statement_imports', 'receipt_images', 'receipts', 'recurring_entries', 'contribution_celebrations', 'contribution_payments', 'contribution_amounts', 'wedding_fund_amounts', 'extra_settlements', 'emergency_fund')
})

describe('表 PF 支出の支払元(口)', () => {
  it('PF1: 楽天カード・その他の家計は出る資産なしで書ける。作る口は fromAssetId を省ける', async () => {
    await createId(alice, expenseBody('rakuten_card', undefined))
    await createId(alice, expenseBody('household_other', null))
  })
  it('PF2: 楽天カードに出る資産を付けると 400', async () => {
    const res = await create(alice, expenseBody('rakuten_card', await walletOf(alice)))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_payment_method' })
  })
  it('PF3: 財布は人の財布なら書け、ほかの人の財布も選べる。直す画面は今の組を返す', async () => {
    const id = await createId(alice, expenseBody('wallet', await walletOf(bob)))
    const e = await (await send(alice, 'GET', `/api/expenses/${id}`)).json<{ paymentMethod: string; fromAssetId: number }>()
    expect(e).toMatchObject({ paymentMethod: 'wallet', fromAssetId: await walletOf(bob) })
  })
  it('PF4: 財布で出る資産が空・無い資産なら 400', async () => {
    expect((await create(alice, expenseBody('wallet', null))).status).toBe(400)
    expect((await create(alice, expenseBody('wallet', 999999))).status).toBe(400)
  })
  it('PF5: 選べない値(現金など)は作れない。直すときは今の組のままなら書け、別の選べない値には変えられない', async () => {
    expect((await create(alice, expenseBody('cash', null))).status).toBe(400)
    // 過去の支出(選べない値)は口で作れないので、選べる値で作ってから直す道は無い。今の組の守りは単体テスト(PF5)と、固定費入力で確かめる
    const id = await createId(alice, expenseBody('household_other', null))
    expect((await send(alice, 'PUT', `/api/expenses/${id}`, await putBody(id, 'cash', null))).status).toBe(400)
    expect((await send(alice, 'PUT', `/api/expenses/${id}`, await putBody(id, 'household_other', null))).status).toBe(200)
  })
  it('PF6: 無いコードは 400。直す口は fromAssetId を省けない', async () => {
    expect((await create(alice, expenseBody('bitcoin', null))).status).toBe(400)
    const id = await createId(alice, expenseBody('rakuten_card', null))
    const { fromAssetId: _, ...noAsset } = await putBody(id, 'rakuten_card', null)
    expect(await (await send(alice, 'PUT', `/api/expenses/${id}`, noAsset)).json()).toEqual({ error: 'invalid_body' })
  })
  it('PF7: 明細データを紐づけた支出は財布にできず、財布の支出には明細データを紐づけられない(409)', async () => {
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: prevDay, amount: 1000 }], thisMonth)], 'a.csv'))
    // カードの支出は同じ日・同じ額で自動で紐づく
    const card = await createId(alice, expenseBody('rakuten_card', null, 1000, prevDay))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': alice }, body: form })).status).toBe(201)
    const res = await send(alice, 'PUT', `/api/expenses/${card}`, { ...(await putBody(card, 'wallet', await walletOf(alice))), occurredOn: prevDay })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'wallet_with_statement' })
    // 財布の支出に、その明細データを紐づけようとすると断る(先に外してから)
    const rowId = (await (await send(alice, 'GET', `/api/expenses/${card}`)).json<{ statementRows: { id: number }[] }>()).statementRows[0]!.id
    expect((await send(alice, 'POST', '/api/review/reject', { statementRowId: rowId, expenseId: card })).status).toBe(200)
    const wallet = await createId(alice, expenseBody('wallet', await walletOf(alice), 1000, prevDay))
    const link = await send(alice, 'POST', '/api/review/link', { statementRowId: rowId, expenseId: wallet })
    expect(link.status).toBe(409)
    expect(await link.json()).toEqual({ error: 'wallet_with_statement' })
  })
  it('PF7: 立て替えは突き合わせの相手にしない(同じ日・同じ額のカードの明細データは未登録の支出になり、探す一覧にも出ない)', async () => {
    const wallet = await createId(alice, expenseBody('wallet', await walletOf(alice), 1500, prevDay))
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: prevDay, amount: 1500 }], thisMonth)], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': alice }, body: form })).status).toBe(201)
    const month = prevDay.slice(0, 7)
    const list = await (await send(alice, 'GET', `/api/expenses?month=${month}`)).json<{ expenses: { id: number; origin: string; amount: number }[] }>()
    expect(list.expenses.filter((e) => e.amount === 1500).map((e) => e.origin).sort()).toEqual(['person', 'statement_purchase'])
    // 要確認のどの項目にも、立て替えは相手(候補・明細に無い支出)として出ない
    type Item = { type: string; candidates?: { id: number }[]; expense?: { id: number } }
    const items = (await (await send(alice, 'GET', '/api/review')).json<{ items: Item[] }>()).items
    expect(items.flatMap((i) => [...(i.candidates ?? []), ...(i.expense ? [i.expense] : [])]).map((e) => e.id)).not.toContain(wallet)
    expect((await send(alice, 'GET', `/api/review/search?expense=${wallet}`)).status).toBe(404)
    const unregistered = list.expenses.find((e) => e.origin === 'statement_purchase')!
    const rowId = (await (await send(alice, 'GET', `/api/expenses/${unregistered.id}`)).json<{ statementRows: { id: number }[] }>()).statementRows[0]!.id
    const found = await (await send(alice, 'GET', `/api/review/search?statementRow=${rowId}`)).json<{ expenses: { id: number }[] }>()
    expect(found.expenses.map((e) => e.id)).not.toContain(wallet)
  })
  it('PF7: 「どれでもない」で候補を全部「別の買い物」にするとき、同じ日・同じ額の立て替えは候補に数えない(拒否の組を作らない)', async () => {
    const day = prevDay.replace(/-10$/, '-14')
    // その他の家計の支出(カードと合わない)は自動で紐づけない = 明細データは候補 1 つのまま自由に残る
    await createId(alice, expenseBody('household_other', null, 2600, day))
    await createId(alice, expenseBody('wallet', await walletOf(alice), 2600, day))
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: day, amount: 2600 }], thisMonth)], 'c.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': alice }, body: form })).status).toBe(201)
    type Item = { type: string; statementRow?: { id: number }; candidates?: { id: number }[] }
    const item = (await (await send(alice, 'GET', '/api/review')).json<{ items: Item[] }>()).items.find((i) => i.candidates?.length)!
    expect((await send(alice, 'POST', '/api/review/none', { statementRowId: item.statementRow!.id })).status).toBe(200)
    expect(await countRows('match_rejections')).toBe(1)
  })
  it('PF7: 明細データの相手の候補だった支出を立て替えに直すと、候補から外れて明細データは未登録の支出になる', async () => {
    const day = prevDay.replace(/-10$/, '-12')
    // その他の家計の支出(カードと合わない)は自動で紐づけず、同じ日・同じ額の明細データの候補になる(未登録の支出は作らない)
    const other = await createId(alice, expenseBody('household_other', null, 2200, day))
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: day, amount: 2200 }], thisMonth)], 'b.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': alice }, body: form })).status).toBe(201)
    const origins = async () =>
      (await (await send(alice, 'GET', `/api/expenses?month=${day.slice(0, 7)}`)).json<{ expenses: { origin: string; amount: number }[] }>()).expenses
        .filter((e) => e.amount === 2200)
        .map((e) => e.origin)
        .sort()
    expect(await origins()).toEqual(['person'])
    const res = await send(alice, 'PUT', `/api/expenses/${other}`, { ...(await putBody(other, 'wallet', await walletOf(alice), 2200)), occurredOn: day })
    expect(res.status).toBe(200)
    expect(await origins()).toEqual(['person', 'statement_purchase'])
  })
  it('固定費入力も同じ規則(PF3・PF4)で、作った支出に出る資産を写す', async () => {
    const w = await walletOf(alice)
    const base = { name: 'サブスク', itemCategoryId: 1, amount: 500, dayOfMonth: 1 }
    expect((await send(alice, 'POST', '/api/recurring', { clientRequestId: `r-${++seq}`, ...base, paymentMethod: 'wallet', fromAssetId: null })).status).toBe(400)
    const created = await send(alice, 'POST', '/api/recurring', { clientRequestId: `r-${++seq}`, ...base, paymentMethod: 'wallet', fromAssetId: w })
    expect(created.status).toBe(201)
    const list = await (await send(alice, 'GET', '/api/recurring')).json<{ items: { fromAssetId: number | null }[] } & Options>()
    expect(list.items[0]!.fromAssetId).toBe(w)
    expect(list.paidFrom.map((o) => o.paymentMethod)).toContain('household_other')
  })
  it('外の AI の道具の一覧も同じ支払元の選択肢を返す', async () => {
    const body = await (await send(alice, 'GET', '/api/payment-methods')).json<Options & { paymentMethods: { code: string }[] }>()
    expect(body.paidFrom).toEqual((await options(alice)).paidFrom)
    expect(body.paymentMethods.map((p) => p.code)).toContain('cash')
  })
})

describe('表 TR・表 TD 振込', () => {
  it('TR1: 負担額が無ければ次の振込を出さない。TD9・TD10: 負担額を入れる・消す(無い人は 404)', async () => {
    const id = (await me(alice)).id
    expect((await memberOf(id)).next).toBeNull()
    expect((await send(alice, 'PUT', '/api/contributions/999999', { fromMonth: START, contribution: 1 })).status).toBe(404)
    expect((await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: -1 })).status).toBe(400)
    expect((await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: 180000 })).status).toBe(200)
    expect((await memberOf(id)).contribution).toBe(180000)
  })
  it('TD10: 負担額は月から効く履歴。同じ月は置き換え、次の月に効く額が表 TR の負担額になり、記録の due はその月に効く額', async () => {
    const id = (await me(alice)).id
    const m0 = thisMonth
    const m1 = addMonths(m0, 1)
    // 記録が無ければ次の月は負担額のある最初の月
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: m1, contribution: 2000 })
    expect((await memberOf(id)).next).toMatchObject({ month: m1, amount: 2000 })
    // それより前の月から効く額を足すと、次の月はその月。同じ月の 2 回目は置き換え
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: m0, contribution: 999 })
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: m0, contribution: 1000 })
    const m = await memberOf(id)
    expect(m.amounts).toEqual([
      { fromMonth: m1, amount: 2000 },
      { fromMonth: m0, amount: 1000 },
    ])
    expect(m).toMatchObject({ contribution: 1000, next: { month: m0, amount: 1000 } })
    await atTime(later(10), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: m0, paid: 1000 }))
    // 次の月が m1 になると、m1 から効く 2,000
    expect(await memberOf(id)).toMatchObject({ contribution: 2000, next: { month: m1, amount: 2000 } })
    await atTime(later(20), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: m1, paid: 2000 }))
    expect((await memberOf(id)).payments.map((p) => [p.month, p.due])).toEqual([
      [m1, 2000],
      [m0, 1000],
    ])
    // 履歴を後から直しても、記録した月の due は変わらない。null は「この月から対象でない」
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: m0, contribution: 5000 })
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: addMonths(m0, 2), contribution: null })
    const after = await memberOf(id)
    expect(after.payments.map((p) => p.due)).toEqual([2000, 1000])
    expect(after.next).toBeNull()
    // なしの期間の後に額があれば、なしの月を飛ばしてその月から
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: addMonths(m0, 4), contribution: 3000 })
    expect((await memberOf(id)).next).toMatchObject({ month: addMonths(m0, 4), amount: 3000 })
    expect((await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: '2026-13', contribution: 1 })).status).toBe(400)
  })
  it('TR2・TD4: 立て替えを引いた額を出し、記録すると次の月分。後から入れた立て替え・振り込んだ差も次に入る。相手の分も記録できる', async () => {
    const id = (await me(bob)).id
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: 120000 })
    // アリスが、ボブの財布で払ったレシートを入れる
    await createId(alice, expenseBody('wallet', await walletOf(bob), 3000))
    await createId(alice, expenseBody('rakuten_card', null, 5000)) // 家計の分は引かない
    const first = (await memberOf(id)).next!
    expect(first).toMatchObject({ amount: 117000, carried: 0, advanceChange: 3000 })
    expect(first.advances.map((a) => a.amount)).toEqual([3000])
    const rec = await atTime(later(10), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: first.month, paid: 116000 }))
    expect(rec.status).toBe(200)
    const bobWallet = await walletOf(bob)
    await atTime(later(20), () => createId(alice, expenseBody('wallet', bobWallet, 700)))
    const next = (await memberOf(id)).next!
    expect(next.month > first.month).toBe(true)
    // 120,000 + (120,000 − 116,000) − 3,700。繰り越し = 出した 117,000 より 1,000 少なく振り込んだ分
    expect(next).toMatchObject({ amount: 120300, carried: 1000, advanceChange: 700 })
    expect(next.advances.map((a) => a.amount)).toEqual([700])
    // 記録の内訳: 記録したときの立て替え 3,000 を引いた 117,000 に 116,000 を振り込んだ(一覧は記録の前に入れた立て替え)
    const [record] = (await memberOf(id)).payments
    expect(record).toMatchObject({ month: first.month, due: 120000, paid: 116000, carried: 0, advanceChange: 3000, expected: 117000 })
    expect(record!.advances.map((a) => a.amount)).toEqual([3000])
  })
  it('TR3・TR4: 立て替えが負担額と同じなら 0、多ければ負(画面が 0 円と繰り越しを出す)', async () => {
    const id = (await me(alice)).id
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: 1000 })
    await createId(alice, expenseBody('wallet', await walletOf(alice), 1000))
    expect((await memberOf(id)).next!.amount).toBe(0)
    await createId(alice, expenseBody('wallet', await walletOf(alice), 500))
    expect((await memberOf(id)).next!.amount).toBe(-500)
  })
  it('TD1・TD2・TD3: 無い人は 404・負担額が無ければ 409・次の月でなければ 409。同じ月の 2 回目も 409', async () => {
    const id = (await me(alice)).id
    expect((await send(alice, 'POST', '/api/contributions/999999/payments', { month: '2026-11', paid: 1 })).status).toBe(404)
    expect(await (await send(alice, 'POST', `/api/contributions/${id}/payments`, { month: '2026-11', paid: 1 })).json()).toEqual({ error: 'no_contribution' })
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: 1000 })
    const month = (await memberOf(id)).next!.month
    const other = month === '2030-01' ? '2030-02' : '2030-01'
    expect(await (await send(alice, 'POST', `/api/contributions/${id}/payments`, { month: other, paid: 1 })).json()).toEqual({ error: 'month_mismatch' })
    expect((await send(alice, 'POST', `/api/contributions/${id}/payments`, { month, paid: -1 })).status).toBe(400)
    expect((await send(alice, 'POST', `/api/contributions/${id}/payments`, { month, paid: 0 })).status).toBe(200)
    expect(await (await send(alice, 'POST', `/api/contributions/${id}/payments`, { month, paid: 0 })).json()).toEqual({ error: 'month_mismatch' })
  })
  it('CB1・CB2・CB3: お祝い(firstRecord)は人ごとにその月分の初めての記録だけ。断られた記録では印を入れず、取り消して入れ直しても出さない', async () => {
    const a = (await me(alice)).id
    const b = (await me(bob)).id
    await send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: START, contribution: 1000 })
    await send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: START, contribution: 1000 })
    const next = (await memberOf(a)).next
    assert(next)
    const month = next.month
    const post = (id: number, minutes: number, m = month) => atTime(later(minutes), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: m, paid: 1000 }))
    // CB1: 断られた記録(次の月でない)はお祝いを出さず、印も入れない
    expect(await (await post(a, 5, addMonths(month, 1))).json()).toEqual({ error: 'month_mismatch' })
    // CB2: 初めての記録。相手の同じ月分も、その人の初めてなので出す(人ごと)
    expect(await (await post(a, 10)).json()).toEqual({ ok: true, firstRecord: true })
    expect(await (await post(b, 10)).json()).toEqual({ ok: true, firstRecord: true })
    // CB3: 取り消して入れ直した同じ月分は出さない(ほかの人が入れ直しても同じ)
    const [p] = (await memberOf(a)).payments
    assert(p)
    expect((await send(alice, 'DELETE', `/api/contributions/${a}/payments/${month}?createdAt=${encodeURIComponent(p.createdAt)}`)).status).toBe(204)
    expect(await (await atTime(later(20), () => send(bob, 'POST', `/api/contributions/${a}/payments`, { month, paid: 900 }))).json()).toEqual({ ok: true, firstRecord: false })
    // 次の月分はまた初めて
    expect(await (await post(a, 30, addMonths(month, 1))).json()).toEqual({ ok: true, firstRecord: true })
  })
  it('表 CB の写真: R2 に無ければ 404、置けばログインした人に webp で配り、同じ写真なら 304', async () => {
    expect((await send(alice, 'GET', '/api/celebration/photo')).status).toBe(404)
    await env.RECEIPTS.put(CELEBRATION_PHOTO_KEY, new Uint8Array([1, 2, 3]))
    try {
      const res = await send(alice, 'GET', '/api/celebration/photo')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/webp')
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
      const etag = res.headers.get('etag')
      assert(etag)
      const again = await request('/api/celebration/photo', { headers: { 'cf-access-jwt-assertion': alice, 'if-none-match': etag } })
      expect(again.status).toBe(304)
      expect((await request('/api/celebration/photo')).status).toBe(401)
    } finally {
      await env.RECEIPTS.delete(CELEBRATION_PHOTO_KEY)
    }
  })
  it('TD5・TD6・TD7・TD8: 取り消せるのは最後の月の、見た版の記録だけ(無い 404・入れ直した別の記録は changed・最後でない 409)', async () => {
    const id = (await me(alice)).id
    await send(alice, 'PUT', `/api/contributions/${id}`, { fromMonth: START, contribution: 1000 })
    const m1 = (await memberOf(id)).next!.month
    await atTime(later(10), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: m1, paid: 1000 }))
    const m2 = (await memberOf(id)).next!.month
    await atTime(later(20), () => send(alice, 'POST', `/api/contributions/${id}/payments`, { month: m2, paid: 900 }))
    const [p2, p1] = (await memberOf(id)).payments
    const del = (month: string, createdAt: string) => send(alice, 'DELETE', `/api/contributions/${id}/payments/${month}?createdAt=${encodeURIComponent(createdAt)}`)
    expect((await del('2099-01', p1!.createdAt)).status).toBe(404)
    expect(await (await del(p1!.month, p1!.createdAt)).json()).toEqual({ error: 'not_latest' })
    expect((await send(alice, 'DELETE', `/api/contributions/${id}/payments/${p2!.month}`)).status).toBe(400) // 版が無い
    expect((await del(p2!.month, 'x')).status).toBe(400) // 版の形でない
    expect((await del('2026-13', p2!.createdAt)).status).toBe(400) // 本当の月でない
    // ほかの端末が取り消して入れ直した後の、古い画面の取り消し
    expect((await del(p2!.month, p2!.createdAt)).status).toBe(204)
    await atTime(later(30), () => send(bob, 'POST', `/api/contributions/${id}/payments`, { month: m2, paid: 1000 }))
    expect(await (await del(p2!.month, p2!.createdAt)).json()).toEqual({ error: 'changed' })
    expect((await memberOf(id)).payments.map((p) => p.paid)).toEqual([1000, 1000])
  })
  it('表 TX: 特別費は誰が払ったかによらず、その月の負担額の比で次の振込に足す。財布で払えば立て替えとして全額引く。記録すると次は増減だけ', async () => {
    const a = (await me(alice)).id
    const b = (await me(bob)).id
    await send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: START, contribution: 180000 })
    await send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: START, contribution: 120000 })
    const day = `${thisMonth}-01` // 今月の 1 日(今日より先にならない日。先の日付は支出の口が future_date で断る)
    // 楽天カードの特別費 1,001 円(6:4 = 600.6・400.4 → 601・400)と、ボブの財布の特別費 64,000 円(38,400・25,600)
    const card = await createId(alice, expenseBody('rakuten_card', null, 1001, day, TRAVEL, 'extra'))
    const wallet = await createId(alice, expenseBody('wallet', await walletOf(bob), 64000, day, TRAVEL, 'extra'))
    // 負担額の始まる前の月の特別費は上乗せしない(口座のお金から出たもの)
    await createId(alice, expenseBody('rakuten_card', null, 500000, `${addMonths(thisMonth, -1)}-20`, TRAVEL, 'extra'))
    const na = (await memberOf(a)).next!
    const nb = (await memberOf(b)).next!
    expect(na).toMatchObject({ amount: 180000 + 601 + 38400, advanceChange: 0, extraChange: 39001 })
    expect(na.extras.map((x) => [x.expenseId, x.amount, x.share])).toEqual([
      [card, 1001, 601],
      [wallet, 64000, 38400],
    ])
    expect(nb).toMatchObject({ amount: 120000 + 400 + 25600 - 64000, advanceChange: 64000, extraChange: 26000 })
    // 記録すると上乗せの和が残り、次の月は増減だけ(記録の内訳にも上乗せが出る)
    expect((await atTime(later(10), () => send(alice, 'POST', `/api/contributions/${a}/payments`, { month: na.month, paid: na.amount }))).status).toBe(200)
    const after = await memberOf(a)
    expect(after.next).toMatchObject({ amount: 180000, carried: 0, extraChange: 0, extras: [] })
    expect(after.payments[0]).toMatchObject({ extraChange: 39001, expected: na.amount })
    expect(after.payments[0]!.extras.map((x) => x.expenseId)).toEqual([card, wallet])
    // 記録の後に特別費を消すと、次の振込から自分の分を引く
    const del = await send(alice, 'DELETE', `/api/expenses/${card}?baseUpdatedAt=${encodeURIComponent(await versionOf(card, alice))}`)
    expect(del.status).toBe(204)
    expect((await memberOf(a)).next).toMatchObject({ amount: 180000 - 601, extraChange: -601 })
  })
  it('TS1・TS2: 振込の外で精算済みにした特別費は上乗せしない(1 件ずつ。ほかの特別費は上乗せのまま)。支出を消すと精算済みの印も消える', async () => {
    const a = (await me(alice)).id
    await send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: START, contribution: 100000 })
    const day = `${thisMonth}-01` // 今月の 1 日(今日より先にならない日。先の日付は支出の口が future_date で断る)
    const settled = await createId(alice, expenseBody('rakuten_card', null, 1000, day, TRAVEL, 'extra'))
    await createId(alice, expenseBody('rakuten_card', null, 300, day, TRAVEL, 'extra'))
    const extra = async () => (await memberOf(a)).next!.extraChange
    expect(await extra()).toBe(1300)
    await seedExtraSettlement(settled, day)
    expect(await extra()).toBe(300)
    expect((await memberOf(a)).next!.extras.map((x) => x.expenseId)).not.toContain(settled)
    const del = await send(alice, 'DELETE', `/api/expenses/${settled}?baseUpdatedAt=${encodeURIComponent(await versionOf(settled, alice))}`)
    expect(del.status).toBe(204)
    expect(await countRows('extra_settlements')).toBe(0)
  })
  it('BD4・M6: 自費はその人の次の振込に全額足す(負担額の比で分けない)。特別費の上乗せと自費の上乗せは別の行(同じ支出でも)。財布で払った自費は立て替えと打ち消す。記録の後は自費の増減も 0 から', async () => {
    const a = (await me(alice)).id
    const b = (await me(bob)).id
    await send(alice, 'PUT', `/api/contributions/${a}`, { fromMonth: START, contribution: 180000 })
    await send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: START, contribution: 120000 })
    const day = `${thisMonth}-01`
    // 楽天カードの 1 件に、家計費 2,000・アリスの自費 700・特別費 1,000(6:4 = 600・400)
    const mixed = await createId(alice, {
      ...expenseBody('rakuten_card', null, 0, day),
      items: [
        { name: '米', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 2000 },
        { name: '化粧品', itemCategoryId: 1, burden: 'personal', burdenUserId: a, taxRate: null, baseAmount: 700 },
        { name: '鍋', itemCategoryId: TRAVEL, burden: 'extra', burdenUserId: null, taxRate: null, baseAmount: 1000 },
      ],
    })
    // ボブが自分の財布でボブの自費 500 を払った: 立て替え 500 と自費 500 で差し引き 0
    const own = await createId(alice, expenseBody('wallet', await walletOf(bob), 500, day, 1, 'personal', b))
    const na = (await memberOf(a)).next!
    const nb = (await memberOf(b)).next!
    expect(na).toMatchObject({ amount: 180000 + 700 + 600, extraChange: 600, personalChange: 700 })
    expect(na.extras.map((x) => [x.expenseId, x.amount, x.share, x.personal])).toEqual([
      [mixed, 1000, 600, false],
      [mixed, 700, 700, true],
    ])
    expect(nb).toMatchObject({ amount: 120000 + 400 + 500 - 500, advanceChange: 500, extraChange: 400, personalChange: 500 })
    expect(nb.extras.map((x) => [x.expenseId, x.amount, x.share, x.personal])).toEqual([
      [mixed, 1000, 400, false],
      [own, 500, 500, true],
    ])
    // 記録すると、記録の内訳に同じ分け方で残り、次の振込の増減は特別費も自費も 0(記録に自費の和を持つ)
    expect((await send(alice, 'POST', `/api/contributions/${a}/payments`, { month: na.month, paid: na.amount })).status).toBe(200)
    const after = await memberOf(a)
    expect(after.payments[0]).toMatchObject({ extraChange: 600, personalChange: 700 })
    expect(after.next).toMatchObject({ extraChange: 0, personalChange: 0, carried: 0 })
  })
  it('BD4・TX1: 負担額の無い人の自費は、その人の次の振込が無い間は出ず、負担額を入れると次の振込の自費の上乗せに全額出る(消えない)', async () => {
    const b = (await me(bob)).id
    const own = await createId(alice, expenseBody('rakuten_card', null, 800, `${thisMonth}-01`, 1, 'personal', b))
    expect((await memberOf(b)).next).toBeNull()
    await send(alice, 'PUT', `/api/contributions/${b}`, { fromMonth: START, contribution: 100000 })
    const nb = (await memberOf(b)).next!
    expect(nb).toMatchObject({ amount: 100000 + 800, extraChange: 0, personalChange: 800 })
    expect(nb.extras.map((x) => [x.expenseId, x.share, x.personal])).toEqual([[own, 800, true]])
  })
  it('TD13・TD14(§1.26 もしもの時のお金): 形の誤り(負・小数・1 億超・欄の過不足)は 400、正しければ 1 つの額を置き換える。入れていなければ 0', async () => {
    const amount = async () => (await (await send(alice, 'GET', '/api/contributions')).json<{ emergencyFund: number }>()).emergencyFund
    expect(await amount()).toBe(0)
    for (const bad of [{ amount: -1 }, { amount: 1.5 }, { amount: 100_000_001 }, {}, { amount: 1, fromMonth: '2026-12' }])
      expect((await send(alice, 'PUT', '/api/contributions/emergency-fund', bad)).status).toBe(400)
    expect((await send(alice, 'PUT', '/api/contributions/emergency-fund', { amount: 100_000_000 })).status).toBe(200)
    expect((await send(bob, 'PUT', '/api/contributions/emergency-fund', { amount: 0 })).status).toBe(200)
    expect(await amount()).toBe(0)
    expect((await send(alice, 'PUT', '/api/contributions/emergency-fund', { amount: 200000 })).status).toBe(200)
    expect(await amount()).toBe(200000)
  })
  it('TD11・TD12(§1.22 結婚資金の月の額): 月から効く履歴で、同じ月は置き換え、null は「この月から積み立てない」。応答は新しい月の順', async () => {
    const fund = async () => (await (await send(alice, 'GET', '/api/contributions')).json<{ weddingFund: { fromMonth: string; amount: number | null }[] }>()).weddingFund
    expect(await fund()).toEqual([])
    expect((await send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 70000 })).status).toBe(200)
    expect((await send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: 75000 })).status).toBe(200)
    expect((await send(bob, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2028-12', amount: null })).status).toBe(200)
    expect(await fund()).toEqual([
      { fromMonth: '2028-12', amount: null },
      { fromMonth: '2026-12', amount: 75000 },
    ])
    expect((await send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-12', amount: -1 })).status).toBe(400)
    expect((await send(alice, 'PUT', '/api/contributions/wedding-fund', { fromMonth: '2026-13', amount: 1 })).status).toBe(400)
  })
})
