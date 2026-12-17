// 毎月決まった支出(データと照合 §1.17・表 Q・§4.12)。表 Q の各行と、月末・日 31・止まっていた日の分の境
import { addMonths, jstDate } from '../shared/dates'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { firstOn } from '../worker/domain/recurring'
import { createOne, MAX_TOTAL_PER_RUN, runRecurring } from '../worker/recurring'
import type { Bindings } from '../worker/types'
import { accessToken, deletePathOf, request, serveTestCerts, statementCsv } from './helpers'
import { addUser, clearTables, withHouseholdDb, deleteStatementPurchases, endRecurring, FAILING_ITEM_NAME, recurringExpenseCount, recurringMade, recurringNextOn, renameRecurring, seedRecurring, setRecurringItemCategory, setRecurringNextOn, unretireItemCategories, withFailingItems, withInterrupt } from './db'

let token: string
let seq = 0
const json = (method: string, body?: unknown) => ({
  method,
  headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const get = (path: string) => request(path, { headers: { 'cf-access-jwt-assertion': token } })
/** 一覧の口が返す登録の版(直す口に送る baseUpdatedAt) */
const versionOfRecurring = async (id: number) =>
  (await (await get('/api/recurring')).json<{ items: { id: number; updatedAt: string }[] }>()).items.find((i) => i.id === id)!.updatedAt
/** 登録から作った支出を、人が一覧から消す(口で) */
async function deleteMade(month: string) {
  const { expenses } = await (await get(`/api/expenses?month=${month}`)).json<{ expenses: { id: number; recurring: boolean }[] }>()
  for (const e of expenses.filter((x) => x.recurring)) expect((await request(await deletePathOf(e.id, token), json('DELETE'))).status).toBe(204)
}
/** 日本時間のその日の 9 時(Cron の 0 時 UTC) */
const at = (date: string) => new Date(`${date}T00:00:00Z`)

afterEach(() => vi.restoreAllMocks())
beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
  await clearTables('entries', 'recurring_entries', 'budgets')
  await unretireItemCategories()
})

const seed = (o: { day: number; nextOn: string; ended?: boolean; amount?: number; payment?: string; fromAssetId?: number; itemCategory?: number; burden?: string }) => seedRecurring({ ...o, key: `seed-${++seq}` })
const made = recurringMade
const nextOn = recurringNextOn

describe('表 Q 毎月決まった支出を作るか', () => {
  it('Q1: next_on が今日なら作り、次の月へ進める(人の支出と同じ形・突き合わせも掛かる)', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 1, skipped: 0, failed: 0 })
    expect(await made(id)).toEqual([
      { spent_on: '2026-10-27', store_name: '家賃', payment_method: 'bank_transfer', origin: 'person', category_id: 4, burden: 'household' as const, amount: 101500 },
    ])
    expect(await nextOn(id)).toBe('2026-11-27')
  })
  it('Q1・BD2: 固定費入力の負担(移行 0023 で特別費の商品カテゴリの固定費入力に付けた)で商品を作る', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27', itemCategory: 1, burden: 'extra' })
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 1, skipped: 0, failed: 0 })
    expect((await made(id)).map((r) => r.burden)).toEqual(['extra'])
  })

  it('Q1: 止まっていた日の分は続けて作り、1 回の判定の上限(全部の登録で 10 件)で止める(残りは次の判定)', async () => {
    const a = await seed({ day: 31, nextOn: '2024-01-31' })
    const b = await seed({ day: 1, nextOn: '2024-01-01' })
    const run = await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    expect(run.created).toBe(MAX_TOTAL_PER_RUN)
    // 日付の古い順に作る(どちらかの登録だけが進み続けない)
    expect((await made(b)).map((r) => r.spent_on)).toEqual(['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01'])
    expect((await made(a)).map((r) => r.spent_on)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31'])
    expect(await nextOn(a)).toBe('2024-06-30')
    const second = await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    expect(second.created).toBe(MAX_TOTAL_PER_RUN)
  })

  it('Q1: 上限は作った数でなく試した数で数える(もうある日だけが続いても 10 回で止める)', async () => {
    const id = await seed({ day: 1, nextOn: '2024-01-01' })
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    await setRecurringNextOn(id, '2024-01-01')
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 0, skipped: MAX_TOTAL_PER_RUN, failed: 0 })
    expect(await nextOn(id)).toBe('2024-11-01')
  })

  it('途中の書き込みが失敗したら tx ごと戻る(支出も next_on の進みも残らない)。ほかの登録は続ける', async () => {
    const bad = await seed({ day: 27, nextOn: '2026-10-27' })
    const good = await seed({ day: 27, nextOn: '2026-10-27' })
    const row = { id: bad, name: '家賃', category_id: 99999, burden: 'household' as const, burden_user_id: null, amount: 101500, payment_method: 'bank_transfer', from_asset_id: null, day_of_month: 27, next_on: '2026-10-27', updated_at: '2026-01-01T00:00:00Z', created_by: 1, card_compatible: 0 }
    // 商品の商品カテゴリが無い(外部キー)= tx の書く文の 3 つ目で落ちる
    await expect(withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { on: '2026-10-27', updatedAt: '2026-01-01T00:00:00Z' }, at('2026-10-27')))).rejects.toThrow()
    expect(await recurringExpenseCount(bad)).toBe(0)
    expect(await nextOn(bad)).toBe('2026-10-27')
    // 判定の中の失敗は数えて、ほかの登録は作る(商品の書き込みだけを落とすトリガーを試しの間だけ置く)
    await renameRecurring(bad, FAILING_ITEM_NAME)
    await withFailingItems(async () => expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 1, skipped: 0, failed: 1 }))
    expect(await made(bad)).toEqual([])
    expect(await nextOn(bad)).toBe('2026-10-27')
    expect((await made(good)).map((r) => r.spent_on)).toEqual(['2026-10-27'])
  })

  it('Q1: その日の支出がもうある(次に作る日を作った日に戻した)ときは作り直さず、次の月へ進めて止まらない', async () => {
    const id = await seed({ day: 27, nextOn: '2026-09-27' })
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-09-27')))
    await setRecurringNextOn(id, '2026-09-27')
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 1, skipped: 1, failed: 0 })
    expect((await made(id)).map((r) => r.spent_on)).toEqual(['2026-09-27', '2026-10-27'])
    expect(await nextOn(id)).toBe('2026-11-27')
  })

  it('Q1: 読んだ後に直された・止められた登録からは作らない(何も書かず next_on も変えない)', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    const row = { id, name: '家賃', category_id: 4, burden: 'household' as const, burden_user_id: null, amount: 101500, payment_method: 'bank_transfer', from_asset_id: null, day_of_month: 27, next_on: '2026-10-27', updated_at: '2000-01-01T00:00:00Z', created_by: 1, card_compatible: 0 }
    // 読んだ時の updated_at と違う = 読んだ後に直された
    expect(await withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { on: '2026-10-27', updatedAt: '2000-01-01T00:00:00Z' }, at('2026-10-27')))).toEqual({ kind: 'changed' })
    // 止められた
    await endRecurring(id, '2026-10-26T00:00:00Z')
    expect(await withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { on: '2026-10-27', updatedAt: '2026-01-01T00:00:00Z' }, at('2026-10-27')))).toEqual({ kind: 'changed' })
    expect(await made(id)).toEqual([])
    expect(await nextOn(id)).toBe('2026-10-27')
  })
  it('Q1: 版は同じで次に作る日だけが読んだ時と違う(読んだ日が古い)登録からは作らない', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    const row = { id, name: '家賃', category_id: 4, burden: 'household' as const, burden_user_id: null, amount: 101500, payment_method: 'bank_transfer', from_asset_id: null, day_of_month: 27, next_on: '2026-09-27', updated_at: '2026-01-01T00:00:00Z', created_by: 1, card_compatible: 0 }
    expect(await withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { on: '2026-09-27', updatedAt: '2026-01-01T00:00:00Z' }, at('2026-10-27')))).toEqual({ kind: 'changed' })
    expect(await made(id)).toEqual([])
    expect(await nextOn(id)).toBe('2026-10-27')
  })

  it('Q2: next_on が明日なら作らない(境: 今日の前日まで作り、今日の翌日は作らない)', async () => {
    const id = await seed({ day: 28, nextOn: '2026-10-28' })
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 0, skipped: 0, failed: 0 })
    expect(await made(id)).toEqual([])
    expect(await nextOn(id)).toBe('2026-10-28')
  })

  it('Q3: 止めた登録は next_on が過ぎていても作らない', async () => {
    const id = await seed({ day: 1, nextOn: '2026-10-01', ended: true })
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))).toEqual({ created: 0, skipped: 0, failed: 0 })
    expect(await made(id)).toEqual([])
  })

  it('同じ日に 2 回走っても 1 つだけ作る・作った支出を消しても作り直さない', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    expect(await made(id)).toHaveLength(1)
    await deleteMade('2026-10')
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    expect(await made(id)).toEqual([])
  })

  it('同じ時刻の判定が 2 回走り(同じ行を読んだ)、間に作った支出を人が消しても作り直さない', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    const row = { id, name: '家賃', category_id: 4, burden: 'household' as const, burden_user_id: null, amount: 101500, payment_method: 'bank_transfer', from_asset_id: null, day_of_month: 27, next_on: '2026-10-27', updated_at: '2026-01-01T00:00:00Z', created_by: 1, card_compatible: 0 }
    const read = { on: '2026-10-27', updatedAt: '2026-01-01T00:00:00Z' }
    expect((await withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { ...read }, at('2026-10-27')))).kind).toBe('created')
    await deleteMade('2026-10')
    // 2 回目は同じ読んだ値・同じ時刻(scheduledTime)。進めた行(next_on・updated_at)が 1 回目と同じになっても作らない
    expect(await withHouseholdDb((db) => createOne(env as unknown as Bindings, db, row, { ...read }, at('2026-10-27')))).toEqual({ kind: 'changed' })
    expect(await made(id)).toEqual([])
    expect(await nextOn(id)).toBe('2026-11-27')
  })

  it('楽天カードで登録すると、人の支出と同じく明細データと突き合わせて紐づける(表 A-1 の 2 行。特別扱いしない)', async () => {
    const thisMonth = jstDate().slice(0, 7)
    const prev = `${addMonths(thisMonth, -1)}-05`
    const csv = statementCsv([{ date: prev, shop: 'NET', amount: 3980 }], thisMonth)
    await clearTables('match_rejections', 'statement_rows', 'statement_imports')
    const form = new FormData()
    form.set('file', new File([csv], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    // 取り込みが作った未登録の支出を消し、行を自由に戻す(人の支出だけを紐づける形にする)
    await deleteStatementPurchases()
    await seed({ day: 5, nextOn: prev, payment: 'rakuten_card', amount: 3980 })
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at(prev)))
    // 登録から作った支出(beforeEach で登録を消すので 1 つだけ)に、3980 円の明細データの行がちょうど 1 つ紐づけられた
    const list = await (await get(`/api/expenses?month=${prev.slice(0, 7)}`)).json<{ expenses: { id: number; recurring: boolean }[] }>()
    const made = list.expenses.filter((e) => e.recurring)
    expect(made).toHaveLength(1)
    const detail = await (await get(`/api/expenses/${made[0]!.id}`)).json<{ statementRows: { amount: number }[] }>()
    expect(detail.statementRows.map((c) => c.amount)).toEqual([3980])
  })

  it('突き合わせの最後の守り(書く時の照らし)に当たったら、その登録は failed で何も作らず次に作る日も進めない(重ねた評価の誤りを黙って書かない)', async () => {
    const thisMonth = jstDate().slice(0, 7)
    const prev = `${addMonths(thisMonth, -1)}-06`
    await clearTables('match_rejections', 'statement_rows', 'statement_imports')
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: prev, shop: 'NET', amount: 4180 }], thisMonth)], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    await deleteStatementPurchases()
    const id = await seed({ day: 6, nextOn: prev, payment: 'rakuten_card', amount: 4180 })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // 自動の紐づけの書き込みだけを飛ばす(断る文は source を書くので飛ばさない)= 評価と書く時の状態が食い違ったのと同じ結果
    const skip = "BEFORE UPDATE OF entry_id ON statement_rows WHEN NEW.entry_origin = 'person' BEGIN SELECT RAISE(IGNORE); END"
    const result = await withInterrupt(skip, () => withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at(prev))))
    expect(result).toEqual({ created: 0, skipped: 0, failed: 1 })
    // 当たったのは最後の守り(refuseStaleAutoLink の NOT NULL)
    expect(log).toHaveBeenCalledWith('recurring create failed', id, prev, expect.objectContaining({ message: expect.stringContaining('statement_rows.source') }))
    expect(await made(id)).toEqual([])
    expect(await nextOn(id)).toBe(prev)
  })
  it('PF7: 支払元が人の財布(立て替え)の登録から作った支出は、同じ日・同じ額の自由な明細データにも紐づけない', async () => {
    const thisMonth = jstDate().slice(0, 7)
    const prev = `${addMonths(thisMonth, -1)}-06`
    await clearTables('match_rejections', 'statement_rows', 'statement_imports')
    const form = new FormData()
    form.set('file', new File([statementCsv([{ date: prev, shop: 'NET', amount: 2980 }], thisMonth)], 'a.csv'))
    expect((await request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })).status).toBe(201)
    await deleteStatementPurchases()
    const { wallets } = await (await get('/api/expense-form')).json<{ wallets: { id: number }[] }>()
    await seed({ day: 6, nextOn: prev, payment: 'wallet', fromAssetId: wallets[0]!.id, amount: 2980 })
    expect(await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at(prev)))).toMatchObject({ created: 1, failed: 0 })
    const list = await (await get(`/api/expenses?month=${prev.slice(0, 7)}`)).json<{ expenses: { id: number; recurring: boolean }[] }>()
    const made = list.expenses.filter((e) => e.recurring)
    expect(made).toHaveLength(1)
    const detail = await (await get(`/api/expenses/${made[0]!.id}`)).json<{ statementRows: unknown[] }>()
    expect(detail.statementRows).toEqual([])
  })
})

describe('毎月決まった支出の口(§4.12)', () => {
  const base = { name: '家賃', itemCategoryId: 4, burden: 'household', burdenUserId: null, amount: 101500, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 27 }

  it('登録すると一覧に出て、次に作る日は今日以後で最初のその日', async () => {
    const res = await request('/api/recurring', json('POST', { clientRequestId: `r-${++seq}`, ...base }))
    expect(res.status).toBe(201)
    const body = await (await get('/api/recurring')).json<{ items: { name: string; nextOn: string }[]; today: string; paymentMethods: { code: string }[] }>()
    expect(body.items).toHaveLength(1)
    expect(body.items[0]!.nextOn).toBe(firstOn(body.today, 27))
    expect(body.paymentMethods.map((p) => p.code)).toContain('bank_transfer')
  })

  it('口が作る鍵の前置き(recurring- など)で始まる要求の鍵は 400(先に取ってその日の自動の支出を飛ばさせない)', async () => {
    for (const key of ['recurring-1-2026-12-27', 'stmt-purchase-x', 'stmt-fee-x', 'import-x']) {
      expect((await request('/api/recurring', json('POST', { clientRequestId: key, ...base }))).status).toBe(400)
      expect(
        (
          await request(
            '/api/expenses',
            json('POST', { clientRequestId: key, receiptId: null, occurredOn: '2026-11-01', storeName: '店', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: null, itemCategoryId: 1, taxRate: null, baseAmount: 100 }], adjustments: [] }),
          )
        ).status,
      ).toBe(400)
    }
    // 同じ体で、前置きで始まらない鍵なら通る(400 が前置きのせいであることの確かめ。途中に含むのはよい)
    expect((await request('/api/recurring', json('POST', { clientRequestId: 'my-recurring-1', ...base }))).status).toBe(201)
    expect(
      (
        await request(
          '/api/expenses',
          json('POST', { clientRequestId: 'my-recurring-2', receiptId: null, occurredOn: '2026-11-01', storeName: '店', paymentMethod: 'household_other', fromAssetId: null, items: [{ name: null, itemCategoryId: 1, taxRate: null, baseAmount: 100 }], adjustments: [] }),
        )
      ).status,
    ).toBe(201)
  })

  it('同じ要求の再送は 2 つにならない(reused)', async () => {
    const key = `r-${++seq}`
    expect((await request('/api/recurring', json('POST', { clientRequestId: key, ...base }))).status).toBe(201)
    const again = await request('/api/recurring', json('POST', { clientRequestId: key, ...base }))
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ reused: true })
  })

  it('断る: 体が読めない・やめた商品カテゴリ・知らない決済方法・今日より前の日(結果の優先順どおり)', async () => {
    const post = (b: object) => request('/api/recurring', json('POST', { clientRequestId: `r-${++seq}`, ...base, ...b }))
    expect((await post({ amount: 0 })).status).toBe(400)
    expect((await request('/api/item-categories/7', json('PATCH', { retired: true }))).status).toBe(200)
    expect(await (await post({ itemCategoryId: 7, paymentMethod: 'nope' })).json()).toEqual({ error: 'invalid_item_category' })
    expect(await (await post({ paymentMethod: 'nope', nextOn: '2000-01-01' })).json()).toEqual({ error: 'invalid_payment_method' })
    expect(await (await post({ nextOn: '2000-01-01' })).json()).toEqual({ error: 'past_date' })
  })

  it('BD1・BD4・BD6: 固定費入力の負担と自費の人を足す・直すで保存して一覧に出す(作る商品の負担は Q1・BD2)。組が表 BD に無いと 400 invalid_burden、直すときに省くと 400', async () => {
    const meId = (await (await get('/api/me')).json<{ id: number }>()).id
    type List = { items: { id: number; burden: string; burdenUserId: number | null }[]; people: { userId: number; name: string }[] }
    const list = async () => (await get('/api/recurring')).json<List>()
    expect((await list()).people.map((p) => p.userId)).toContain(meId)
    const { id } = await (await request('/api/recurring', json('POST', { clientRequestId: `r-${++seq}`, ...base, burden: 'personal', burdenUserId: meId }))).json<{ id: number }>()
    expect((await list()).items.find((i) => i.id === id)).toMatchObject({ burden: 'personal', burdenUserId: meId })
    const today = (await (await get('/api/recurring')).json<{ today: string }>()).today
    const put = async (b: object) => request(`/api/recurring/${id}`, json('PUT', { ...base, nextOn: today, baseUpdatedAt: await versionOfRecurring(id), ...b }))
    expect((await put({ burden: 'extra', burdenUserId: null })).status).toBe(200)
    expect((await list()).items.find((i) => i.id === id)).toMatchObject({ burden: 'extra', burdenUserId: null })
    expect(await (await put({ burden: 'personal', burdenUserId: null })).json()).toEqual({ error: 'invalid_burden' })
    const { burden: _b, burdenUserId: _u, ...noBurden } = base
    expect((await request(`/api/recurring/${id}`, json('PUT', { ...noBurden, nextOn: today, baseUpdatedAt: await versionOfRecurring(id) }))).status).toBe(400)
    expect(await (await request('/api/recurring', json('POST', { clientRequestId: `r-${++seq}`, ...base, burden: 'household', burdenUserId: meId }))).json()).toEqual({ error: 'invalid_burden' })
    await request(`/api/recurring/${id}`, json('DELETE'))
  })

  it('直すと次から効き、止めると一覧から消える。止めた登録は直せない(404)', async () => {
    const res = await request('/api/recurring', json('POST', { clientRequestId: `r-${++seq}`, ...base }))
    const { id } = await res.json<{ id: number }>()
    const today = (await (await get('/api/recurring')).json<{ today: string }>()).today
    expect((await request(`/api/recurring/${id}`, json('PUT', { ...base, amount: 99000, nextOn: today, baseUpdatedAt: await versionOfRecurring(id) }))).status).toBe(200)
    expect((await (await get('/api/recurring')).json<{ items: { id: number; amount: number }[] }>()).items.find((i) => i.id === id)).toMatchObject({ amount: 99000 })
    expect((await request(`/api/recurring/${id}`, json('DELETE'))).status).toBe(204)
    expect((await (await get('/api/recurring')).json<{ items: unknown[] }>()).items).toEqual([])
    expect(await (await request(`/api/recurring/${id}`, json('PUT', { ...base, nextOn: today, baseUpdatedAt: '2000-01-01T00:00:00Z' }))).json()).toEqual({ error: 'not_found' })
    expect((await request(`/api/recurring/${id}`, json('DELETE'))).status).toBe(404)
  })

  it('止めていない登録が指す商品カテゴリはやめられない(409 used_by_recurring)。止めればやめられる', async () => {
    const id = await seed({ day: 27, nextOn: '2030-01-27', itemCategory: 6 })
    const retire = () => request('/api/item-categories/6', json('PATCH', { retired: true }))
    const refused = await retire()
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'used_by_recurring' })
    await request(`/api/recurring/${id}`, json('DELETE'))
    expect((await retire()).status).toBe(200)
  })

  it('直すとき、次に作る日を変えなければ過ぎた日のままでよい(額だけ直せる)。変えて今日より前なら past_date', async () => {
    const id = await seed({ day: 27, nextOn: '2026-08-27' })
    const put = async (b: object) => request(`/api/recurring/${id}`, json('PUT', { ...base, baseUpdatedAt: await versionOfRecurring(id), ...b }))
    expect((await put({ amount: 90000, nextOn: '2026-08-27' })).status).toBe(200)
    expect(await (await put({ nextOn: '2026-08-28' })).json()).toEqual({ error: 'past_date' })
  })

  it('VR14 直す小窓を開いている間に毎日の判定が次に作る日を進めた(版が進んだ)ら、409 changed で戻さない', async () => {
    const id = await seed({ day: 27, nextOn: '2026-08-27' })
    const opened = await versionOfRecurring(id)
    await setRecurringNextOn(id, '2026-09-27', '2030-01-01T00:00:00Z') // Cron が進めた(版も進む)
    const res = await request(`/api/recurring/${id}`, json('PUT', { ...base, amount: 95000, nextOn: '2026-08-27', baseUpdatedAt: opened }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'changed' })
    expect(await nextOn(id)).toBe('2026-09-27')
  })

  it('商品カテゴリの守り: やめた商品カテゴリで登録はできない(DB でも止まる)。未分類を使う登録があっても、未分類をやめるのは system_category', async () => {
    expect((await request('/api/item-categories/7', json('PATCH', { retired: true }))).status).toBe(200)
    await expect(seed({ day: 1, nextOn: '2030-01-01', itemCategory: 7 })).rejects.toThrow(/recurring expense category retired/)
    const ok = await seed({ day: 1, nextOn: '2030-01-01', itemCategory: 3 })
    await expect(setRecurringItemCategory(ok, 7)).rejects.toThrow(/recurring expense category retired/)
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; systemRole: string | null }[] }>()
    const unc = itemCategories.find((c) => c.systemRole === 'uncategorized')!.id
    await seed({ day: 1, nextOn: '2030-01-01', itemCategory: unc })
    const res = await request(`/api/item-categories/${unc}`, json('PATCH', { retired: true }))
    expect(await res.json()).toEqual({ error: 'system_category' })
  })

  it('一覧の口は自動で作った支出に recurring の印を付ける', async () => {
    const id = await seed({ day: 27, nextOn: '2026-10-27' })
    await withHouseholdDb((db) => runRecurring(env as unknown as Bindings, db, at('2026-10-27')))
    const list = await (await get('/api/expenses?month=2026-10')).json<{ expenses: { storeName: string; recurring: boolean }[] }>()
    expect(list.expenses.find((e) => e.storeName === '家賃')!.recurring).toBe(true)
    expect(id).toBeGreaterThan(0)
  })
})
