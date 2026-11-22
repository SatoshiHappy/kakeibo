// 確かめる一覧と、一覧での人の操作。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§2.2〜§2.4
import { Hono } from 'hono'
import { ORIGIN_RULES } from '../../shared/origins'
import { dayDiff, Matcher, type FreeExpense, type FreeRow } from '../domain/match'
import { reconcileStatements } from '../domain/reconcile'
import { nowIso } from '../time'
import type { AppEnv } from '../types'
import { reviewAckDiffBody, reviewAckNoStatementBody, reviewNoneBody, reviewPairBody, reviewSearchQuery } from '../../shared/contracts/inputs'
import { chargeForAction, linkToPerson, pricedCharge, pricedCharges, unlink } from '../db/statement_rows'
import { upsertDiffAck } from '../db/diff_acks'
import { deleteOrphanStatementExpense, personExpense } from '../db/entries'
import { allRejections, insertRejection, rejectedExpensesOf } from '../db/match_rejections'
import { insertNoStatementAck } from '../db/no_statement_acks'
import { methodLabels } from '../db/payment_methods'
import {
  expenseForRelease,
  freePersonExpenses,
  personExpenseAmount,
  personExpenseDiff,
  personExpensesForReview,
  searchChargesForExpense,
  searchExpensesForCharge,
} from '../db/reads/review'
import { all, first, run, type RowOf } from '../db/run'
import { billingMonths } from '../db/statement_imports'

type ChargeRow = Pick<RowOf<typeof pricedCharges>, 'id' | 'occurred_on' | 'description' | 'card_user' | 'amount'>
type ExpenseRow = Pick<RowOf<typeof personExpensesForReview>, 'id' | 'occurred_on' | 'store_name' | 'payment_method' | 'amount'>

const presentCharge = (c: ChargeRow) => ({ id: c.id, usedOn: c.occurred_on, merchant: c.description, cardUser: c.card_user, amount: c.amount })
const presentExpense = (e: ExpenseRow) => ({ id: e.id, spentOn: e.occurred_on, storeName: e.store_name, paymentMethod: e.payment_method, amount: e.amount })

/** 取り込み済みの明細の期間: 取り込んだ請求月 M ごとに M の前の月(§3.0・J2) */
function coveredMonths(billingMonths: string[]) {
  return new Set(
    billingMonths.map((m) => {
      const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1))
      return d.toISOString().slice(0, 7)
    }),
  )
}

/** 確かめる一覧の項目(表 L)。一覧の口と、ホームの件数(ホームの口)が使う */
export async function reviewItems(db: D1Database, w: number) {
  const [charges, expenses, rejectionRows, months] = await run(db, pricedCharges(), personExpensesForReview(), allRejections(), billingMonths())
  const rejections = rejectionRows.map((r) => ({ rowId: r.statement_row_id, expenseId: r.entry_id }))
  const covered = coveredMonths(months.map((m) => m.billing_month))

  const freeCharges = charges.filter((ch) => ch.entry_id === null || (ch.entry_origin !== null && ORIGIN_RULES[ch.entry_origin].standsForRow))
  const freeRows: FreeRow[] = freeCharges.map((ch) => ({
    id: ch.id,
    usedOn: ch.occurred_on,
    amount: ch.amount,
    statementExpenseId: ch.entry_origin !== null && ORIGIN_RULES[ch.entry_origin].standsForRow ? ch.entry_id : null,
  }))
  const freeExpenseRows = expenses.filter((e) => e.charge_count === 0)
  const freeExpenses: FreeExpense[] = freeExpenseRows.map((e) => ({
    id: e.id,
    spentOn: e.occurred_on,
    amount: e.amount,
    cardCompatible: e.card_compatible === 1,
  }))
  const matcher = new Matcher(freeRows, freeExpenses, rejections, w)
  const chargeById = new Map(charges.map((ch) => [ch.id, ch]))
  const expenseById = new Map(expenses.map((e) => [e.id, e]))
  const rejected = new Set(rejections.map((r) => `${r.rowId}:${r.expenseId}`))

  const items: unknown[] = []
  // L1: 結ばれていない行で候補がある(表 A-1 の 3〜6 行)
  for (const r of freeRows.filter((r) => r.statementExpenseId === null)) {
    const cands = matcher.candidates(r)
    if (cands.length === 0) continue
    items.push({ type: 'row_candidates', charge: presentCharge(chargeById.get(r.id)!), candidates: cands.map((p) => presentExpense(expenseById.get(p.id)!)) })
  }
  for (const p of freeExpenses) {
    const e = expenseById.get(p.id)!
    const cRows = matcher.candidateRows(p)
    const statementRows = cRows.filter((r) => r.statementExpenseId !== null)
    if (statementRows.length > 0) {
      // L2: まとめる候補(表 A-2 の 1 行)
      items.push({ type: 'merge_candidates', expense: presentExpense(e), charges: statementRows.map((r) => presentCharge(chargeById.get(r.id)!)) })
      continue
    }
    if (cRows.length > 0) continue // 表 A-2 の 2 行: L1 の候補として出る
    if (!covered.has(p.spentOn.slice(0, 7))) continue // 3 行: 明細がまだ来ていない
    if (e.statement_expected !== 1) continue // 6 行
    if (e.acked === 1) continue // 5 行
    // 4 行: 明細に無い。別の人の支出に結ばれた似た行(E(P))があれば重複の疑いの印
    const similar = charges.filter(
      (ch) =>
        ch.entry_origin !== null && ORIGIN_RULES[ch.entry_origin].byPerson &&
        ch.entry_id !== p.id &&
        ch.amount === p.amount &&
        dayDiff(ch.occurred_on, p.spentOn) <= w &&
        (ch.occurred_on === p.spentOn || p.cardCompatible) &&
        !rejected.has(`${ch.id}:${p.id}`),
    )
    items.push({ type: 'no_statement', expense: presentExpense(e), duplicateSuspects: similar.map(presentCharge) })
  }
  // L4: 結び済みの支出の差(表 A-3)
  for (const e of expenses.filter((e) => e.charge_count > 0)) {
    const diff = (e.charge_total ?? 0) - e.amount
    if (diff === 0 || e.accepted_diff === diff) continue
    items.push({
      type: 'diff',
      expense: presentExpense(e),
      diff,
      charges: charges.filter((ch) => ch.entry_id === e.id).map(presentCharge),
    })
  }
  return items
}

export const review = new Hono<AppEnv>()

review.get('/', async (c) => {
  const db = c.env.DB
  const [items, methods] = await Promise.all([
    reviewItems(db, Number(c.env.MATCH_WINDOW_DAYS)),
    all(db, methodLabels()),
  ])
  return c.json({ items, paymentMethods: methods })
})

// 探して足す(データと照合 §4.9): 相手の日付の前後 31 日から、額の差・日付の差の小さい順に 20 件
review.get('/search', async (c) => {
  const q = reviewSearchQuery.safeParse({ charge: c.req.query('charge'), expense: c.req.query('expense') })
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const db = c.env.DB
  if (q.data.charge !== undefined) {
    const ch = await first(db, pricedCharge(q.data.charge))
    if (!ch) return c.json({ error: 'not_found' }, 404)
    const results = await all(db, searchExpensesForCharge(q.data.charge, ch.occurred_on, ch.amount))
    return c.json({
      expenses: results.map((e) => ({ id: e.id, spentOn: e.occurred_on, storeName: e.store_name, paymentMethod: e.payment_method, amount: e.amount })),
    })
  }
  const e = await first(db, personExpenseAmount(q.data.expense))
  if (!e) return c.json({ error: 'not_found' }, 404)
  const results = await all(db, searchChargesForExpense(q.data.expense, e.occurred_on, e.amount))
  return c.json({ charges: results.map(presentCharge) })
})

async function load(db: D1Database, chargeId: number, expenseId?: number) {
  const charge = await first(db, chargeForAction(chargeId))
  const expense = expenseId === undefined ? null : await first(db, personExpense(expenseId))
  return { charge, expense }
}

// 行を人の支出に結ぶ(候補を選ぶ・支出を探して足す・まとめる候補を選ぶ)。額が違ってもよい(差は表 A-3)
review.post('/link', async (c) => {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.env.DB
  const { charge, expense } = await load(db, parsed.data.chargeId, parsed.data.expenseId)
  if (!charge || !expense) return c.json({ error: 'not_found' }, 404)
  if (charge.amount === null) return c.json({ error: 'charge_without_amount' }, 409)
  if (charge.entry_origin !== null && ORIGIN_RULES[charge.entry_origin].byPerson) return c.json({ error: 'charge_already_linked' }, 409) // 付け替えは先に外す
  const statementExpenseId = charge.entry_origin !== null && ORIGIN_RULES[charge.entry_origin].standsForRow ? charge.entry_id : null
  const writes = [
    linkToPerson(charge.id, expense.id, statementExpenseId),
    ...(statementExpenseId !== null ? [deleteOrphanStatementExpense(statementExpenseId)] : []),
  ]
  const matching = await reconcileStatements(c.env, [charge.occurred_on, expense.occurred_on], {
    excludeRowIds: [charge.id],
    excludeExpenseIds: [expense.id],
  })
  await run(db, ...writes, ...matching)
  return c.json({ ok: true })
})

// 「別の買い物」: 組を拒否に入れ、結ばれていれば外す(§2.2)
review.post('/reject', async (c) => {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.env.DB
  const user = c.get('user')
  const { charge, expense } = await load(db, parsed.data.chargeId, parsed.data.expenseId)
  if (!charge || !expense) return c.json({ error: 'not_found' }, 404)
  const linked = charge.entry_origin !== null && ORIGIN_RULES[charge.entry_origin].byPerson && charge.entry_id === expense.id
  const writes = [insertRejection(charge.id, expense.id, user.id, nowIso()), ...(linked ? [unlink(charge.id, expense.id)] : [])]
  // 外したことで支出に行が 1 つも残らなければ、その支出も自由になる(評価に重ねる)
  const freedExpense = linked ? await first(db, expenseForRelease(expense.id)) : null
  const matching = await reconcileStatements(c.env, [charge.occurred_on, expense.occurred_on], {
    freedRowIds: linked ? [charge.id] : [],
    extraRejections: [{ rowId: charge.id, expenseId: expense.id }],
    ...(freedExpense && freedExpense.n === 1
      ? {
          expense: {
            id: freedExpense.id,
            spentOn: freedExpense.occurred_on,
            amount: freedExpense.amount,
            cardCompatible: freedExpense.card_compatible === 1,
            key: freedExpense.client_request_id,
          },
        }
      : {}),
  })
  await run(db, ...writes, ...matching)
  return c.json({ ok: true })
})

// 「どれでもない」: 今の候補を全部拒否に入れ、表 A-1(7 行 → 明細の支出)を掛ける(§2.3)
review.post('/none', async (c) => {
  const parsed = reviewNoneBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.env.DB
  const user = c.get('user')
  const { charge } = await load(db, parsed.data.chargeId)
  if (!charge) return c.json({ error: 'not_found' }, 404)
  if (charge.entry_id !== null || charge.amount === null) return c.json({ error: 'not_free' }, 409)
  const w = Number(c.env.MATCH_WINDOW_DAYS)
  const [results, rej] = await run(db, freePersonExpenses(), rejectedExpensesOf(charge.id))
  const matcher = new Matcher(
    [{ id: charge.id, usedOn: charge.occurred_on, amount: charge.amount, statementExpenseId: null }],
    results.map((e) => ({ id: e.id, spentOn: e.occurred_on, amount: e.amount, cardCompatible: e.card_compatible === 1 })),
    rej.map((r) => ({ rowId: charge.id, expenseId: r.entry_id })),
    w,
  )
  const cands = matcher.candidates({ id: charge.id, usedOn: charge.occurred_on, amount: charge.amount, statementExpenseId: null })
  const now = nowIso()
  const writes = cands.map((p) => insertRejection(charge.id, p.id, user.id, now))
  const matching = await reconcileStatements(c.env, [charge.occurred_on], {
    extraRejections: cands.map((p) => ({ rowId: charge.id, expenseId: p.id })),
  })
  await run(db, ...writes, ...matching)
  return c.json({ ok: true })
})

// 「明細に無い」を確認済みにする(表 A-2 の 5 行)
review.post('/ack-no-statement', async (c) => {
  const parsed = reviewAckNoStatementBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  try {
    await run(c.env.DB, insertNoStatementAck(parsed.data.expenseId, c.get('user').id, nowIso()))
  } catch (e) {
    if (e instanceof Error && e.message.includes('FOREIGN KEY constraint failed')) return c.json({ error: 'not_found' }, 404)
    throw e
  }
  return c.json({ ok: true })
})

// 「差あり」を「このまま」にする: 今の差を覚える。差が変わればまた出る(表 A-3)
review.post('/ack-diff', async (c) => {
  const parsed = reviewAckDiffBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.env.DB
  const row = await first(db, personExpenseDiff(parsed.data.expenseId))
  if (!row) return c.json({ error: 'not_found' }, 404)
  if (row.diff === null || row.diff === 0) return c.json({ error: 'no_diff' }, 409)
  const seen = parsed.data.diff ?? row.diff
  if (seen !== row.diff) return c.json({ error: 'changed' }, 409)
  // 読んだ後に差が変わっていたら書かない(書くときに差をもう一度確かめる)
  const [res] = await run(db, upsertDiffAck(parsed.data.expenseId, seen, c.get('user').id, nowIso()))
  if (res.changes === 0) return c.json({ error: 'changed' }, 409)
  return c.json({ ok: true })
})
