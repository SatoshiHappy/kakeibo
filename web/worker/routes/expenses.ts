// 支出の口。正本: docs/設計/データと照合.md §1.6・§2.2・§2.3・§5
import { Hono, type Context } from 'hono'
import { ORIGIN_RULES } from '../../shared/origins'
import { z } from 'zod'
import { distribute, NoDistributionTarget } from '../domain/distribute'
import { matchWindowDays, reconcileStatements } from '../services/reconcile'
import { jstDate, nowIso } from '../../shared/dates'
import { createBody, deleteExpenseQuery, expenseBody, itemCategoryBody, month, type ExpenseContent } from '../../shared/contracts/inputs'
import type { AppEnv } from '../types'
import { countStatementRowsOfExpense, occurredOnOfExpenseStatementRows } from '../db/statement_rows'
import { itemCategoryRetirements } from '../db/item_categories'
import { deleteAdjustments, insertAdjustment } from '../db/entry_adjustments'
import { bumpVersion, deleteExpense, expenseCreatedByRequest, expenseForEdit, insertExpense, updateExpenseHead } from '../db/entries'
import { deleteItems, insertItem, itemCategory, itemRefsOfExpense, setItemCategory } from '../db/items'
import { methodsWithStatementExpected } from '../db/payment_methods'
import { wallets } from '../db/assets'
import { checkPaidFrom, paidFromCheckReads } from '../services/paidFrom'
import { WALLET } from '../domain/paidFrom'
import { markFirstSaved } from '../db/receipts'
import { insertHistory } from '../db/entry_history'
import { itemCategoryAmounts } from '../services/itemCategories'
import { historyBy } from '../http/via'
import { itemCategoriesWithRole, expensesInMonth, itemCategoriesInMonth, receiptForSave } from '../db/reads/expenses'
import { ok, transact, transactOk, type Tx } from '../db/run'
import { expenseDetail, presentRow } from '../services/expenses'
import { must } from '../../shared/must'
import { burdenPairOk, type BurdenCode } from '../../shared/burdens'
import { members } from '../db/users'

/** 負担と負担の人の組が表 BD の起きる行で、負担の人が世帯の利用者か(BD5・BD6 と、世帯に居ない人 = 400 invalid_burden) */
function validBurdens(t: Tx, items: readonly { burden: BurdenCode; burdenUserId: number | null }[]) {
  const people = new Set(t.all(members()).map((p) => p.id))
  return items.every((it) => burdenPairOk(it.burden, it.burdenUserId) && (it.burdenUserId === null || people.has(it.burdenUserId)))
}

function validItemCategoryIds(t: Tx, ids: number[], allowRetired: Set<number>) {
  const usable = new Set(t.all(itemCategoryRetirements()).filter((r) => r.retired_at === null || allowRetired.has(r.id)).map((r) => r.id))
  return ids.every((id) => usable.has(id))
}

/** 商品ごとの額(配る先の無い外税・割引なら null = 422 no_distribution_target。計算だけなので tx の外で先に出し、断るのは優先順の位置) */
function amountsOrNull(body: ExpenseContent) {
  try {
    return amounts(body)
  } catch (e) {
    if (e instanceof NoDistributionTarget) return null
    throw e
  }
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
  const [[rows, items, itemCategories, methods, walletRows], categoryAmounts] = transactOk(c.var.db, (t) => [
    t.run(expensesInMonth(m.data), itemCategoriesInMonth(m.data), itemCategoriesWithRole(), methodsWithStatementExpected(), wallets()),
    itemCategoryAmounts(t, { from: m.data, to: m.data }, m.data),
  ] as const)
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
    amounts: categoryAmounts,
  })
})

expenses.get('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const detail = transactOk(c.var.db, (t) => expenseDetail(t, id))
  return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
})

/** 断りの状態の番号(§4.7・§5・表 VR・表 PF) */
const STATUS = {
  not_found: 404,
  receipt_not_found: 404,
  invalid_item_category: 400,
  invalid_burden: 400,
  invalid_payment_method: 400,
  images_not_stored: 409,
  receipt_already_saved: 409,
  expense_from_statement_is_fixed: 409,
  changed: 409,
  wallet_with_statement: 409,
  no_distribution_target: 422,
} as const

/** 作った支出か、送り直しなら前の要求が作った支出とその時の版 */
type Created = { id: number; reused: { updatedAt: string } | null }

// 下書きから保存 / 手入力で保存(§2.2)。読みから書きまで(突き合わせを含む)が 1 回の tx なので、自動の紐づけの断り(表 VR の VR22・VR23)・同時の送り直しは起きない
expenses.post('/', async (c) => {
  const parsed = await parse(c, createBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.occurredOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const user = c.get('user').id
  const w = matchWindowDays(c.env)
  const dist = amountsOrNull(body)
  const now = nowIso()
  const key = body.clientRequestId
  const r = transact(c.var.db, (t) => {
    const existing = t.first(expenseCreatedByRequest(key))
    // 送り直し: 前の要求で保存済み。reused と、その要求が作った時の版(created_at = 作った時の updated_at)を付ける。
    // 画面はこの版で今の入力を直す(PUT)ので、作った後にほかの人が直していれば 409 changed で断られる(§4.7)
    if (existing) return ok<Created>({ id: existing.id, reused: { updatedAt: existing.created_at } })
    if (!validItemCategoryIds(t, body.items.map((i) => i.itemCategoryId), new Set())) return t.refuse('invalid_item_category')
    if (!validBurdens(t, body.items)) return t.refuse('invalid_burden')
    if (body.receiptId !== null) {
      const receipt = t.first(receiptForSave(body.receiptId))
      if (!receipt) return t.refuse('receipt_not_found')
      if (receipt.unstored > 0) return t.refuse('images_not_stored')
      if (receipt.saved > 0) return t.refuse('receipt_already_saved')
    }
    if (!dist) return t.refuse('no_distribution_target')
    const paid = checkPaidFrom(body, t.run(...paidFromCheckReads(body)), null)
    if (paid === null) return t.refuse('invalid_payment_method')
    // 突き合わせの書き込みも同じ tx に入れる(§3.0)。新しい支出は自由なので評価に重ねる(立て替えは明細データの相手にしない = 表 PF の PF7)
    const matching =
      body.paymentMethod === WALLET
        ? []
        : reconcileStatements(t, w, [body.occurredOn], {
            expense: { id: -1, occurredOn: body.occurredOn, amount: total(dist), cardCompatible: paid.cardCompatible, key, version: null },
          })
    const [inserted] = t.run(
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
          registeredBy: user,
        },
        now,
      ),
      ...itemWrites(key, body, dist),
      ...(body.receiptId !== null ? [markFirstSaved(body.receiptId, now)] : []),
      ...matching,
    )
    return ok<Created>({ id: inserted.lastRowId, reused: null })
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  const { id, reused } = r.value
  return reused ? c.json({ id, reused: true, updatedAt: reused.updatedAt }, 200) : c.json({ id }, 201)
})

// 人の支出を直す(日付・店・支払元・商品・調整)。紐づけは今のまま(§2.2)
expenses.put('/:id{[0-9]+}', async (c) => {
  const parsed = await parse(c, expenseBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.occurredOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const id = Number(c.req.param('id'))
  const w = matchWindowDays(c.env)
  const dist = amountsOrNull(body)
  const by = historyBy(c)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const row = t.first(expenseForEdit(id))
    if (!row) return t.refuse('not_found')
    if (!ORIGIN_RULES[row.origin].byPerson) return t.refuse('expense_from_statement_is_fixed')
    // 開いた後にほかの人(端末)が直していたら断る(黙って前の直しを消さない。2026-11-17 ユーザー回答)
    if (row.updated_at !== body.baseUpdatedAt) return t.refuse('changed')
    const current = t.all(itemRefsOfExpense(id))
    const keep = new Set(current.map((x) => x.category_id)) // やめた商品カテゴリでも、すでに付いている商品はそのまま直せる
    if (!validItemCategoryIds(t, body.items.map((i) => i.itemCategoryId), keep)) return t.refuse('invalid_item_category')
    if (!validBurdens(t, body.items)) return t.refuse('invalid_burden')
    if (!dist) return t.refuse('no_distribution_target')
    const paid = checkPaidFrom(body, t.run(...paidFromCheckReads(body)), { paymentMethod: row.payment_method, fromAssetId: row.from_asset_id })
    if (paid === null) return t.refuse('invalid_payment_method')
    const linked = must(t.first(countStatementRowsOfExpense(id)), 'COUNT は 1 行を返す')
    // 明細データを紐づけた支出は立て替えにできない(表 PF の PF7。先に明細データを外す)
    if (body.paymentMethod === WALLET && linked.n > 0) return t.refuse('wallet_with_statement')
    const key = row.client_request_id
    // 直す前と後の日付の周りを掛け直す(§3.0 の掛け直す範囲)。自由な支出なら直した後の値で評価に重ねる。立て替えにしたなら候補から外す(表 PF の PF7)
    const matching = reconcileStatements(
      t,
      w,
      [row.occurred_on, body.occurredOn],
      body.paymentMethod === WALLET
        ? { excludeExpenseIds: [id] }
        : linked.n === 0
          ? { expense: { id, occurredOn: body.occurredOn, amount: total(dist), cardCompatible: paid.cardCompatible, key, version: null } }
          : {},
    )
    // 表 EH の EH4: 直す前の内容を残す
    t.run(insertHistory(id, 'update', by, now), updateExpenseHead(id, body, now), deleteItems(id), deleteAdjustments(id), ...itemWrites(key, body, dist), ...matching)
    return ok(id)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ id: r.value })
})

// 商品カテゴリと負担だけを直す(未登録の支出・手数料の支出で直せるのはここだけ。§6 の J6。負担は表 BD)
expenses.patch('/:id{[0-9]+}/items/:position{[0-9]+}', async (c) => {
  const parsed = await parse(c, itemCategoryBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const position = Number(c.req.param('position'))
  const { itemCategoryId, baseUpdatedAt } = parsed.data
  const burden = parsed.data.burden === undefined ? null : { burden: parsed.data.burden, burdenUserId: parsed.data.burdenUserId ?? null }
  const by = historyBy(c)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [[item], [row], onExpense] = t.run(itemCategory(id, position), expenseForEdit(id), itemRefsOfExpense(id))
    if (!item || !row) return t.refuse('not_found') // 表 VR の VR7
    // 開いた後にほかの人が直した(表 VR の VR8)
    if (row.updated_at !== baseUpdatedAt) return t.refuse('changed')
    // やめた商品カテゴリは、この支出の商品にすでに付いているものなら使える(PUT と同じ支出の単位。§1.6)
    if (!validItemCategoryIds(t, [itemCategoryId], new Set(onExpense.map((x) => x.category_id)))) return t.refuse('invalid_item_category')
    if (burden && !validBurdens(t, [burden])) return t.refuse('invalid_burden')
    // 表 EH の EH7: 直す前の内容を残す。最後の文(直した後の支出の読み)の結果 = 進めた後の版
    const [, , , [after]] = t.run(insertHistory(id, 'set_item_category', by, now), bumpVersion(id, now), setItemCategory(id, position, itemCategoryId, burden), expenseForEdit(id))
    return ok(must(after, '同じ tx で読んだ支出はある').updated_at)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ id, updatedAt: r.value })
})

// 人の支出を消す。紐づけられていた行は紐づけられていない状態に戻り、レシートは下書きに戻る(§2.2)
// 表 VR の VR1〜VR3・VR6(VR4・VR5 は起きない)
expenses.delete('/:id{[0-9]+}', async (c) => {
  const q = deleteExpenseQuery.safeParse(c.req.query())
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const id = Number(c.req.param('id'))
  const w = matchWindowDays(c.env)
  const by = historyBy(c)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const row = t.first(expenseForEdit(id))
    if (!row) return t.refuse('not_found') // VR1
    if (!ORIGIN_RULES[row.origin].byPerson) return t.refuse('expense_from_statement_is_fixed') // VR2
    // 開いた後にほかの人が直した(表 VR の VR3)
    if (row.updated_at !== q.data.baseUpdatedAt) return t.refuse('changed')
    const freed = t.all(occurredOnOfExpenseStatementRows(id))
    // 消した支出の日付と、外れた行の利用日の周りを掛け直す。同じ tx で、消した後のデータとして評価する
    const matching = reconcileStatements(t, w, [row.occurred_on, ...freed.map((f) => f.occurred_on)], { removedExpenseId: id })
    // 表 EH の EH1: 消す前の内容を残す
    t.run(insertHistory(id, 'delete', by, now), deleteExpense(id), ...matching)
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.body(null, 204)
})
