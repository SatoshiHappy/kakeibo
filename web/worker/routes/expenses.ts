// 支出の口。正本: docs/設計/データと照合.md §1.6・§2.2・§2.3・§5
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { distribute, NoDistributionTarget } from '../domain/distribute'
import { reconcileStatements } from '../domain/reconcile'
import { jstDate, nowIso } from '../time'
import { createBody, expenseBody, itemCategoryBody, month, type ExpenseContent } from '../../shared/contracts/inputs'
import type { AppEnv } from '../types'
import { chargesOfExpenseStmt, countChargesOfExpense, usedOnOfExpenseCharges } from '../db/card_charges'
import { listCategoryRetirements } from '../db/categories'
import { adjustmentsOfExpenseStmt, deleteAdjustmentsStmt, insertAdjustmentStmt } from '../db/expense_adjustments'
import {
  bumpVersionStmt,
  claimVersionStmts,
  deleteExpenseStmt,
  expenseCreatedByRequest,
  expenseForDelete,
  expenseForEdit,
  expenseIdByRequest,
  insertPersonExpenseStmt,
} from '../db/expenses'
import { deleteItemsStmt, insertItemStmt, itemCategoriesOfExpense, itemCategory, itemRefsOfExpense, itemsOfExpenseStmt, setItemCategoryStmt } from '../db/items'
import { cardCompatibleOf, methodsWithStatementExpectedStmt } from '../db/payment_methods'
import { markFirstSavedStmt } from '../db/receipts'
import { categoriesWithRoleStmt, expenseRow, expensesInMonthStmt, itemCategoriesInMonthStmt, receiptForSave, type ExpenseRow } from '../db/reads/expenses'
import { expenseByRequestRef, idRef, type Ref } from '../db/ref'
import { listStockRetirements } from '../db/stock_items'

// 新しく付ける品物はやめていないものだけ。直すときは、直す前に付いていた品物ならやめていても付けられる(費目と同じ。§1.6)
async function validStockItemIds(db: D1Database, ids: (number | null)[], allowRetired: Set<number>) {
  const wanted = ids.filter((id): id is number => id !== null)
  if (wanted.length === 0) return true
  const results = await listStockRetirements(db)
  const usable = new Set(results.filter((r) => r.retired_at === null || allowRetired.has(r.id)).map((r) => r.id))
  return wanted.every((id) => usable.has(id))
}

async function validCategoryIds(db: D1Database, ids: number[], allowRetired: Set<number>) {
  const results = await listCategoryRetirements(db)
  const usable = new Set(results.filter((r) => r.retired_at === null || allowRetired.has(r.id)).map((r) => r.id))
  return ids.every((id) => usable.has(id))
}

function amounts(body: ExpenseContent) {
  const positioned = body.items.map((it, i) => ({ position: i + 1, baseAmount: it.baseAmount, taxRate: it.taxRate }))
  return distribute(positioned, body.adjustments)
}

function itemStatements(db: D1Database, expenseRef: Ref, body: ExpenseContent, dist: Map<number, number>) {
  return [
    ...body.items.map((it, i) => insertItemStmt(db, expenseRef, i + 1, it, dist.get(i + 1)!)),
    ...body.adjustments.map((a) => insertAdjustmentStmt(db, expenseRef, a)),
  ]
}

async function cardCompatible(db: D1Database, code: string) {
  const pm = await cardCompatibleOf(db, code)
  return pm ? pm.card_compatible === 1 : null
}

const total = (dist: Map<number, number>) => [...dist.values()].reduce((a, b) => a + b, 0)

async function parse<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined)
  return schema.safeParse(json)
}

function presentRow(r: ExpenseRow) {
  return {
    id: r.id,
    origin: r.origin,
    receiptId: r.receipt_id,
    spentOn: r.spent_on,
    storeName: r.store_name,
    paymentMethod: r.payment_method,
    registeredBy: r.registered_by_name,
    amount: r.amount,
    chargeCount: r.charge_count,
    diff: r.charge_count > 0 ? (r.charge_total ?? 0) - r.amount : null,
    updatedAt: r.updated_at,
    // 確かめる一覧で人が片付けたか(表 W の W6・W7)
    noStatementAcked: r.no_statement_acked === 1,
    acceptedDiff: r.accepted_diff,
    // 毎月決まった支出から自動で作った(一覧の「自動」の印。データと照合 §4.12)
    recurring: r.recurring_id !== null,
  }
}

export const expenses = new Hono<AppEnv>()

expenses.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  // 一覧の画面(データと照合 §4.8)が 1 回で出せるよう、品目の費目の並び・費目・支払い方法を添える
  const db = c.env.DB
  const [rows, items, categories, methods] = await db.batch<Record<string, unknown>>([
    expensesInMonthStmt(db, m.data),
    itemCategoriesInMonthStmt(db, m.data),
    categoriesWithRoleStmt(db),
    methodsWithStatementExpectedStmt(db),
  ])
  const catIds = new Map<number, number[]>()
  for (const i of items!.results) {
    const list = catIds.get(i.expense_id as number) ?? []
    if (!list.includes(i.category_id as number)) list.push(i.category_id as number)
    catIds.set(i.expense_id as number, list)
  }
  return c.json({
    expenses: (rows!.results as ExpenseRow[]).map((r) => ({ ...presentRow(r), categoryIds: catIds.get(r.id) ?? [] })),
    categories: categories!.results.map((r) => ({ id: r.id, name: r.name, kind: r.kind, retired: r.retired === 1, systemRole: r.systemRole })),
    paymentMethods: methods!.results.map((r) => ({ code: r.code, label: r.label, statementExpected: r.statement_expected === 1 })),
  })
})

/** 支出 1 件の詳しい形(`GET /api/expenses/:id` と確かめて保存の画面の口 §4.7)。無ければ null */
export async function expenseDetail(db: D1Database, id: number) {
  const row = await expenseRow(db, id)
  if (!row) return null
  const [items, adjustments, charges] = await db.batch([itemsOfExpenseStmt(db, id), adjustmentsOfExpenseStmt(db, id), chargesOfExpenseStmt(db, id)])
  return {
    ...presentRow(row),
    items: (items.results as Record<string, unknown>[]).map((i) => ({
      position: i.position,
      name: i.name,
      categoryId: i.category_id,
      taxRate: i.tax_rate,
      baseAmount: i.base_amount,
      amount: i.amount,
      stockItemId: i.stock_item_id,
      stockQuantity: i.stock_quantity,
    })),
    adjustments: (adjustments.results as Record<string, unknown>[]).map((a) => ({ kind: a.kind, amount: a.amount, taxRate: a.tax_rate })),
    charges: (charges.results as Record<string, unknown>[]).map((ch) => ({
      id: ch.id,
      billingMonth: ch.billing_month,
      usedOn: ch.used_on,
      merchant: ch.merchant,
      cardUser: ch.card_user,
      amount: ch.amount,
    })),
  }
}

expenses.get('/:id{[0-9]+}', async (c) => {
  const detail = await expenseDetail(c.env.DB, Number(c.req.param('id')))
  return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
})

// 下書きから保存 / 手入力で保存(§2.2)
expenses.post('/', async (c) => {
  const parsed = await parse(c, createBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.spentOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const db = c.env.DB
  const user = c.get('user')

  const existing = await expenseCreatedByRequest(db, body.clientRequestId)
  // 送り直し: 前の要求で保存済み。reused と、その要求が作った時の版(created_at = 作った時の updated_at)を付ける。
  // 画面はこの版で今の入力を直す(PUT)ので、作った後にほかの人が直していれば 409 changed で断られる(§4.7)
  if (existing) return c.json({ id: existing.id, reused: true, updatedAt: existing.created_at }, 200)

  if (!(await validCategoryIds(db, body.items.map((i) => i.categoryId), new Set()))) return c.json({ error: 'invalid_category' }, 400)
  if (!(await validStockItemIds(db, body.items.map((i) => i.stockItemId), new Set()))) return c.json({ error: 'invalid_stock_item' }, 400)
  if (body.receiptId !== null) {
    const r = await receiptForSave(db, body.receiptId)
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

  const compatible = await cardCompatible(db, body.paymentMethod)
  if (compatible === null) return c.json({ error: 'invalid_payment_method' }, 400)

  const now = nowIso()
  const ref = expenseByRequestRef(body.clientRequestId)
  // 照合の書き込みも同じ batch に入れる(§3.0)。新しい支出は自由なので評価に重ねる
  const matching = await reconcileStatements(c.env, [body.spentOn], {
    expense: {
      id: -1,
      spentOn: body.spentOn,
      amount: total(dist),
      cardCompatible: compatible,
      ref,
    },
  })
  try {
    await db.batch([
      insertPersonExpenseStmt(db, body, user.id, now),
      ...itemStatements(db, ref, body, dist),
      ...(body.receiptId !== null ? [markFirstSavedStmt(db, body.receiptId, now)] : []),
      ...matching,
    ])
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (msg.includes('UNIQUE constraint failed: expenses.receipt_id')) return c.json({ error: 'receipt_already_saved' }, 409)
    if (msg.includes('UNIQUE constraint failed: expenses.client_request_id')) {
      const again = await expenseCreatedByRequest(db, body.clientRequestId)
      return c.json({ id: again!.id, reused: true, updatedAt: again!.created_at }, 200)
    }
    if (msg.includes('FOREIGN KEY constraint failed')) return c.json({ error: 'invalid_reference' }, 400)
    throw e
  }
  const created = (await expenseIdByRequest(db, body.clientRequestId))!
  return c.json({ id: created.id }, 201)
})

// 人の支出を直す(日付・店・支払い方法・品目・調整)。結びは今のまま(§2.2)
expenses.put('/:id{[0-9]+}', async (c) => {
  const parsed = await parse(c, expenseBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const body = parsed.data
  if (body.spentOn > jstDate()) return c.json({ error: 'future_date' }, 400)
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const row = await expenseForEdit(db, id)
  if (!row) return c.json({ error: 'not_found' }, 404)
  if (row.origin !== 'person') return c.json({ error: 'statement_expense_is_fixed' }, 409)
  // 開いた後にほかの人(端末)が直していたら断る(黙って前の直しを消さない。2026-11-17 ユーザー回答)。書く batch でももう一度確かめる
  if (row.updated_at !== body.baseUpdatedAt) return c.json({ error: 'changed' }, 409)

  const current = await itemRefsOfExpense(db, id)
  const keep = new Set(current.map((r) => r.category_id)) // やめた商品カテゴリでも、すでに付いている商品はそのまま直せる
  if (!(await validCategoryIds(db, body.items.map((i) => i.categoryId), keep))) return c.json({ error: 'invalid_category' }, 400)
  const keepStock = new Set(current.flatMap((r) => (r.stock_item_id === null ? [] : [r.stock_item_id]))) // 品物も商品カテゴリと同じ
  if (!(await validStockItemIds(db, body.items.map((i) => i.stockItemId), keepStock))) return c.json({ error: 'invalid_stock_item' }, 400)

  let dist: Map<number, number>
  try {
    dist = amounts(body)
  } catch (e) {
    if (e instanceof NoDistributionTarget) return c.json({ error: 'no_distribution_target' }, 422)
    throw e
  }
  const compatible = await cardCompatible(db, body.paymentMethod)
  if (compatible === null) return c.json({ error: 'invalid_payment_method' }, 400)
  const linked = await countChargesOfExpense(db, id)
  const ref = idRef(id)
  // 直す前と後の日付の周りを掛け直す(§3.0 の掛け直す範囲)。自由な支出なら直した後の値で評価に重ねる
  const matching = await reconcileStatements(
    c.env,
    [row.spent_on, body.spentOn],
    linked!.n === 0
      ? { expense: { id, spentOn: body.spentOn, amount: total(dist), cardCompatible: compatible, ref } }
      : {},
  )
  try {
    await db.batch([
      ...claimVersionStmts(db, id, body, nowIso()),
      deleteItemsStmt(db, id),
      deleteAdjustmentsStmt(db, id),
      ...itemStatements(db, ref, body, dist),
      ...matching,
    ])
  } catch (e) {
    if (e instanceof Error && e.message.includes('NOT NULL constraint failed: expenses.updated_at')) return c.json({ error: 'changed' }, 409)
    if (e instanceof Error && e.message.includes('FOREIGN KEY constraint failed')) return c.json({ error: 'invalid_reference' }, 400)
    throw e
  }
  return c.json({ id })
})

// 費目だけを直す(明細の支出・手数料の支出で直せるのはここだけ。§6 の J6)
expenses.patch('/:id{[0-9]+}/items/:position{[0-9]+}', async (c) => {
  const parsed = await parse(c, itemCategoryBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const position = Number(c.req.param('position'))
  const item = await itemCategory(db, id, position)
  if (!item) return c.json({ error: 'not_found' }, 404)
  // やめた費目は、この支出の品目にすでに付いているものなら使える(PUT と同じ支出の単位。§1.6)
  const onExpense = await itemCategoriesOfExpense(db, id)
  if (!(await validCategoryIds(db, [parsed.data.categoryId], new Set(onExpense.map((r) => r.category_id))))) return c.json({ error: 'invalid_category' }, 400)
  const now = nowIso() // 版の式は同じ時刻を 2 回受ける
  await db.batch([
    setItemCategoryStmt(db, id, position, parsed.data.categoryId),
    bumpVersionStmt(db, id, now),
  ])
  return c.json({ id })
})

// 人の支出を消す。結ばれていた行は結ばれていない状態に戻り、レシートは下書きに戻る(§2.2)
expenses.delete('/:id{[0-9]+}', async (c) => {
  const db = c.env.DB
  const id = Number(c.req.param('id'))
  const row = await expenseForDelete(db, id)
  if (!row) return c.json({ error: 'not_found' }, 404)
  if (row.origin !== 'person') return c.json({ error: 'statement_expense_is_fixed' }, 409)
  const freed = await usedOnOfExpenseCharges(db, id)
  // 消した支出の日付と、外れた行の利用日の周りを掛け直す。同じ batch で、消した後のデータとして評価する
  const matching = await reconcileStatements(c.env, [row.spent_on, ...freed.map((f) => f.used_on)], { removedExpenseId: id })
  await db.batch([deleteExpenseStmt(db, id), ...matching])
  return c.body(null, 204)
})
