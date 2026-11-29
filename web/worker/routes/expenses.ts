// 支出の口。正本: docs/設計/データと照合.md §1.6・§2.2・§2.3・§5
import { Hono, type Context } from 'hono'
import { ORIGIN_RULES } from '../../shared/origins'
import { z } from 'zod'
import { distribute, NoDistributionTarget } from '../domain/distribute'
import { matchWindowDays, reconcileStatements, retryOnStaleAutoLink } from '../services/reconcile'
import { changed, refusedResponse } from '../http/refused'
import { jstDate, nowIso } from '../../shared/dates'
import { createBody, deleteExpenseQuery, expenseBody, itemCategoryBody, month, type ExpenseContent } from '../../shared/contracts/inputs'
import type { AppEnv } from '../types'
import { countStatementRowsOfExpense, occurredOnOfExpenseStatementRows } from '../db/statement_rows'
import { itemCategoryRetirements } from '../db/item_categories'
import { deleteAdjustments, insertAdjustment } from '../db/entry_adjustments'
import { claimVersion, claimVersionOf, deleteExpense, expenseCreatedByRequest, expenseForEdit, insertExpense, isChangedAfterRead, isDuplicateEntryRequest, isReceiptAlreadySaved } from '../db/entries'
import { deleteItems, insertItem, itemCategory, itemRefsOfExpense, setItemCategory } from '../db/items'
import { methodsWithStatementExpected } from '../db/payment_methods'
import { wallets } from '../db/assets'
import { checkPaidFrom, paidFromCheckReads } from '../services/paidFrom'
import { WALLET } from '../domain/paidFrom'
import { markFirstSaved } from '../db/receipts'
import { insertHistory } from '../db/entry_history'
import { historyBy } from '../http/via'
import { itemCategoriesWithRole, expensesInMonth, itemCategoriesInMonth, receiptForSave } from '../db/reads/expenses'
import { all, first, run, transactOk, type Db } from '../db/run'
import { stockRetirements } from '../db/stock_items'
import { expenseDetail, presentRow } from '../services/expenses'
import { must } from '../../shared/must'

// 新しく付ける品物はやめていないものだけ。直すときは、直す前に付いていた品物ならやめていても付けられる(商品カテゴリと同じ。§1.6)
async function validStockItemIds(db: Db, ids: (number | null)[], allowRetired: Set<number>) {
  const wanted = ids.filter((id): id is number => id !== null)
  if (wanted.length === 0) return true
  const results = await all(db, stockRetirements())
  const usable = new Set(results.filter((r) => r.retired_at === null || allowRetired.has(r.id)).map((r) => r.id))
  return wanted.every((id) => usable.has(id))
}

async function validItemCategoryIds(db: Db, ids: number[], allowRetired: Set<number>) {
  const results = await all(db, itemCategoryRetirements())
  const usable = new Set(results.filter((r) => r.retired_at === null || allowRetired.has(r.id)).map((r) => r.id))
  return ids.every((id) => usable.has(id))
}

function amounts(body: ExpenseContent) {
  const positioned = body.items.map((it, i) => ({ position: i + 1, baseAmount: it.baseAmount, taxRate: it.taxRate }))
  return distribute(positioned, body.adjustments)
}

/** 支出(鍵 expenseKey)の商品と調整を入れる文 */
function itemWrites(expenseKey: string, body: ExpenseContent, dist: Map<number, number>) {
  return [...body.items.map((it, i) => insertItem(expenseKey, { ...it, position: i + 1, amount: must(dist.get(i + 1), 'distribute は全部の商品の額を返す') })), ...body.adjustments.map((a) => insertAdjustment(expenseKey, a))]
}

const total = (dist: Map<number, number>) => [...dist.values()].reduce((a, b) => a + b, 0)

async function parse<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

export const expenses = new Hono<AppEnv>()

expenses.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  // 一覧の画面(データと照合 §4.8)が 1 回で出せるよう、各商品の商品カテゴリの並び・商品カテゴリ・決済方法を添える
  const db = c.var.db
  const [rows, items, itemCategories, methods, walletRows] = await run(
    db,
    expensesInMonth(m.data),
    itemCategoriesInMonth(m.data),
    itemCategoriesWithRole(),
    methodsWithStatementExpected(),
    wallets(),
  )
  const catIds = new Map<number, number[]>()
  for (const i of items) {
    const list = catIds.get(i.entry_id) ?? []
    if (!list.includes(i.category_id)) list.push(i.category_id)
    catIds.set(i.entry_id, list)
  }
  return c.json({
    expenses: rows.map((r) => ({ ...presentRow(r), itemCategoryIds: catIds.get(r.id) ?? [] })),
    itemCategories: itemCategories.map((r) => ({ id: r.id, name: r.name, kind: r.kind, retired: r.retired === 1, systemRole: r.systemRole })),
    paymentMethods: methods.map((r) => ({ code: r.code, label: r.label, statementExpected: r.statement_expected === 1 })),
    wallets: walletRows.map((w) => ({ id: w.id, name: w.name })),
  })
})

expenses.get('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const detail = transactOk(c.var.db, (t) => expenseDetail(t, id))
  return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
})

// 下書きから保存 / 手入力で保存(§2.2)。自動の紐づけが読んだ後の変化で断られたら 1 回やり直す(表 VR の VR22・VR23)
expenses.post('/', (c) => retryOnStaleAutoLink(() => createExpense(c), () => changed(c)))
async function createExpense(c: Context<AppEnv>) {
  const parsed = await parse(c, createBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.occurredOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const db = c.var.db
  const user = c.get('user')

  const existing = await first(db, expenseCreatedByRequest(body.clientRequestId))
  // 送り直し: 前の要求で保存済み。reused と、その要求が作った時の版(created_at = 作った時の updated_at)を付ける。
  // 画面はこの版で今の入力を直す(PUT)ので、作った後にほかの人が直していれば 409 changed で断られる(§4.7)
  if (existing) return c.json({ id: existing.id, reused: true, updatedAt: existing.created_at }, 200)

  if (!(await validItemCategoryIds(db, body.items.map((i) => i.itemCategoryId), new Set()))) return c.json({ error: 'invalid_item_category' }, 400)
  if (!(await validStockItemIds(db, body.items.map((i) => i.stockItemId), new Set()))) return c.json({ error: 'invalid_stock_item' }, 400)
  if (body.receiptId !== null) {
    const r = await first(db, receiptForSave(body.receiptId))
    if (!r) return c.json({ error: 'receipt_not_found' }, 404)
    if (r.unstored > 0) return c.json({ error: 'images_not_stored' }, 409)
    if (r.saved > 0) return c.json({ error: 'receipt_already_saved' }, 409)
  }

  let dist: Map<number, number>
  try {
    dist = amounts(body)
  } catch (e) {
    if (e instanceof NoDistributionTarget) return c.json({ error: 'no_distribution_target' }, 422)
    throw e
  }

  const paid = checkPaidFrom(body, await run(db, ...paidFromCheckReads(body)), null)
  if (paid === null) return c.json({ error: 'invalid_payment_method' }, 400)
  const compatible = paid.cardCompatible

  const now = nowIso()
  const key = body.clientRequestId
  // 突き合わせの書き込みも同じ batch に入れる(§3.0)。新しい支出は自由なので評価に重ねる(立て替えは明細データの相手にしない = 表 PF の PF7)
  const matching =
    body.paymentMethod === WALLET
      ? []
      : transactOk(db, (t) =>
          reconcileStatements(t, matchWindowDays(c.env), [body.occurredOn], {
            expense: { id: -1, occurredOn: body.occurredOn, amount: total(dist), cardCompatible: compatible, key, version: null },
          }),
        )
  let createdId: number
  try {
    const [inserted] = await run(
      db,
      insertExpense(
        {
          origin: 'person',
          key,
          receiptId: body.receiptId,
          feeRow: null,
          recurringId: null,
          occurredOn: body.occurredOn,
          storeName: body.storeName,
          paymentMethod: body.paymentMethod,
          fromAssetId: body.fromAssetId,
          registeredBy: user.id,
        },
        now,
      ),
      ...itemWrites(key, body, dist),
      ...(body.receiptId !== null ? [markFirstSaved(body.receiptId, now)] : []),
      ...matching,
    )
    createdId = inserted.lastRowId
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (isReceiptAlreadySaved(e)) return c.json({ error: 'receipt_already_saved' }, 409)
    if (isDuplicateEntryRequest(e)) {
      // 同時の送り直しが先に作った。読み直すまでに消されていれば 404(表 VR の読み直しの規則)
      const again = await first(db, expenseCreatedByRequest(body.clientRequestId))
      return again ? c.json({ id: again.id, reused: true, updatedAt: again.created_at }, 200) : c.json({ error: 'not_found' }, 404)
    }
    if (msg.includes('FOREIGN KEY constraint failed')) return c.json({ error: 'invalid_reference' }, 400)
    throw e
  }
  return c.json({ id: createdId }, 201)
}

// 人の支出を直す(日付・店・支払元・商品・調整)。紐づけは今のまま(§2.2)
expenses.put('/:id{[0-9]+}', (c) => retryOnStaleAutoLink(() => updateExpense(c), () => changed(c)))
async function updateExpense(c: Context<AppEnv>) {
  const parsed = await parse(c, expenseBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.occurredOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const row = await first(db, expenseForEdit(id))
  if (!row) return c.json({ error: 'not_found' }, 404)
  if (!ORIGIN_RULES[row.origin].byPerson) return c.json({ error: 'expense_from_statement_is_fixed' }, 409)
  // 開いた後にほかの人(端末)が直していたら断る(黙って前の直しを消さない。2026-11-17 ユーザー回答)。書く batch でももう一度確かめる
  if (row.updated_at !== body.baseUpdatedAt) return c.json({ error: 'changed' }, 409)

  const current = await all(db, itemRefsOfExpense(id))
  const keep = new Set(current.map((r) => r.category_id)) // やめた商品カテゴリでも、すでに付いている商品はそのまま直せる
  if (!(await validItemCategoryIds(db, body.items.map((i) => i.itemCategoryId), keep))) return c.json({ error: 'invalid_item_category' }, 400)
  const keepStock = new Set(current.flatMap((r) => (r.stock_item_id === null ? [] : [r.stock_item_id]))) // 品物も商品カテゴリと同じ
  if (!(await validStockItemIds(db, body.items.map((i) => i.stockItemId), keepStock))) return c.json({ error: 'invalid_stock_item' }, 400)

  let dist: Map<number, number>
  try {
    dist = amounts(body)
  } catch (e) {
    if (e instanceof NoDistributionTarget) return c.json({ error: 'no_distribution_target' }, 422)
    throw e
  }
  const paid = checkPaidFrom(body, await run(db, ...paidFromCheckReads(body)), { paymentMethod: row.payment_method, fromAssetId: row.from_asset_id })
  if (paid === null) return c.json({ error: 'invalid_payment_method' }, 400)
  const compatible = paid.cardCompatible
  const linked = must(await first(db, countStatementRowsOfExpense(id)), 'COUNT は 1 行を返す')
  // 明細データを紐づけた支出は立て替えにできない(表 PF の PF7。先に明細データを外す)
  if (body.paymentMethod === WALLET && linked.n > 0) return c.json({ error: 'wallet_with_statement' }, 409)
  const key = row.client_request_id
  // 直す前と後の日付の周りを掛け直す(§3.0 の掛け直す範囲)。自由な支出なら直した後の値で評価に重ねる。立て替えにしたなら候補から外す(表 PF の PF7)
  const w = matchWindowDays(c.env)
  const matching = transactOk(db, (t) => reconcileStatements(
    t,
    w,
    [row.occurred_on, body.occurredOn],
    body.paymentMethod === WALLET
      ? { excludeExpenseIds: [id] }
      : linked.n === 0
        ? { expense: { id, occurredOn: body.occurredOn, amount: total(dist), cardCompatible: compatible, key, version: null } }
        : {},
  ))
  try {
    const now = nowIso()
    // 表 EH の EH4・EH8: 直す前の内容を残す(読んだバージョンのままのときだけ。直す文が断られれば batch ごと戻る)
    await run(db, insertHistory(id, body.baseUpdatedAt, 'update', historyBy(c), now), ...claimVersion(id, body, now), deleteItems(id), deleteAdjustments(id), ...itemWrites(key, body, dist), ...matching)
  } catch (e) {
    // 読んだ後に、この支出が直された・消された、この支出かほかの支出の支払元と紐づけが変わった(表 PF の PF7)= 表 VR の読み直しの規則
    if (isChangedAfterRead(e)) return refusedResponse(c, expenseForEdit(id))
    throw e
  }
  return c.json({ id })
}

// 商品カテゴリだけを直す(未登録の支出・手数料の支出で直せるのはここだけ。§6 の J6)
expenses.patch('/:id{[0-9]+}/items/:position{[0-9]+}', async (c) => {
  const parsed = await parse(c, itemCategoryBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const position = Number(c.req.param('position'))
  const [[item], [row], onExpense] = await run(db, itemCategory(id, position), expenseForEdit(id), itemRefsOfExpense(id))
  if (!item || !row) return c.json({ error: 'not_found' }, 404) // 表 VR の VR7
  // 開いた後にほかの人が直した(表 VR の VR8)。書く batch でももう一度確かめる(VR10)
  if (row.updated_at !== parsed.data.baseUpdatedAt) return c.json({ error: 'changed' }, 409)
  // やめた商品カテゴリは、この支出の商品にすでに付いているものなら使える(PUT と同じ支出の単位。§1.6)
  if (!(await validItemCategoryIds(db, [parsed.data.itemCategoryId], new Set(onExpense.map((r) => r.category_id))))) return c.json({ error: 'invalid_item_category' }, 400)
  let after: { updated_at: string } | undefined
  try {
    const now = nowIso()
    // 表 EH の EH6・EH8: 直す前の内容を残す
    // 最後の文(直した後の支出の読み)の結果。batch の文を足したら位置を直す
    ;[, , , , [after]] = await run(
      db,
      insertHistory(id, parsed.data.baseUpdatedAt, 'set_item_category', historyBy(c), now),
      ...claimVersionOf(id, parsed.data.baseUpdatedAt, now),
      setItemCategory(id, position, parsed.data.itemCategoryId),
      expenseForEdit(id),
    )
  } catch (e) {
    if (isChangedAfterRead(e)) return refusedResponse(c, expenseForEdit(id)) // VR10
    throw e
  }
  // 書く時に支出が無かった(版を進める文・直す文が 0 行で通った)= VR11
  if (!after) return c.json({ error: 'not_found' }, 404)
  return c.json({ id, updatedAt: after.updated_at })
})

// 人の支出を消す。紐づけられていた行は紐づけられていない状態に戻り、レシートは下書きに戻る(§2.2)
// 表 VR の VR1〜VR6
expenses.delete('/:id{[0-9]+}', (c) => retryOnStaleAutoLink((attempt) => deleteOne(c, attempt), () => changed(c)))
/** attempt = 何回目か(0 から)。やり直しのときに支出が無ければ、書く時にもう無かったのと同じ 204(VR5) */
async function deleteOne(c: Context<AppEnv>, attempt: number) {
  const q = deleteExpenseQuery.safeParse(c.req.query())
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const row = await first(db, expenseForEdit(id))
  if (!row) return attempt > 0 ? c.body(null, 204) : c.json({ error: 'not_found' }, 404) // VR1(やり直しで無いのは VR5)
  if (!ORIGIN_RULES[row.origin].byPerson) return c.json({ error: 'expense_from_statement_is_fixed' }, 409)
  // 開いた後にほかの人が直した(表 VR の VR3)。書く batch でも読んだ版の行だけを消す(VR4)
  if (row.updated_at !== q.data.baseUpdatedAt) return c.json({ error: 'changed' }, 409)
  const freed = await all(db, occurredOnOfExpenseStatementRows(id))
  // 消した支出の日付と、外れた行の利用日の周りを掛け直す。同じ batch で、消した後のデータとして評価する
  const w = matchWindowDays(c.env)
  const matching = transactOk(db, (t) => reconcileStatements(t, w, [row.occurred_on, ...freed.map((f) => f.occurred_on)], { removedExpenseId: id }))
  try {
    // 書く時にもう無ければ消す文は 0 行で通り、204(VR5)。表 EH の EH1・EH8: 消す前の内容を残す(書く時にもう無い・バージョンが違えば 0 行 = EH2・EH3)
    await run(db, insertHistory(id, q.data.baseUpdatedAt, 'delete', historyBy(c), nowIso()), ...deleteExpense(id, q.data.baseUpdatedAt), ...matching)
  } catch (e) {
    if (isChangedAfterRead(e)) return refusedResponse(c, expenseForEdit(id), () => c.body(null, 204)) // VR4・VR5
    throw e
  }
  return c.body(null, 204)
}
