// 確かめる一覧と、一覧での人の操作。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§2.2〜§2.4
import { WALLET } from '../domain/paidFrom'
import { Hono } from 'hono'
import { originHas } from '../../shared/origins'
import { Matcher } from '../domain/match'
import { reconcileStatements, matchWindowDays } from '../services/reconcile'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { reviewAckDiffBody, reviewAckNoStatementBody, reviewNoneBody, reviewPairBody, reviewSearchQuery } from '../../shared/contracts/inputs'
import { statementRowForAction, linkToPerson, pricedStatementRow, unlink } from '../db/statement_rows'
import { upsertDiffAck } from '../db/diff_acks'
import { deleteOrphanUnregisteredExpense, personExpense } from '../db/entries'
import { insertRejection, rejectedExpensesOf } from '../db/match_rejections'
import { insertNoStatementAck, isAckWithoutPersonExpense } from '../db/no_statement_acks'
import { insertOrphanHistory } from '../db/entry_history'
import { carrySettlement } from '../db/extra_settlements'
import { historyBy } from '../http/via'
import { methodLabels } from '../db/payment_methods'
import {
  expenseForRelease,
  freePersonExpenses,
  personExpenseAmount,
  personExpenseDiff,
  searchStatementRowsForExpense,
  searchExpensesForStatementRow,
} from '../db/reads/review'
import { ok, transact, transactOk, type Tx } from '../db/run'
import { presentStatementRow, reviewItems } from '../services/review'

export const review = new Hono<AppEnv>()

review.get('/', async (c) => {
  const w = matchWindowDays(c.env)
  const [items, methods] = transactOk(c.var.db, (t) => [reviewItems(t, w), t.all(methodLabels())] as const)
  return c.json({ items, paymentMethods: methods })
})

// 探して足す(データと照合 §4.9): 相手の日付の前後 31 日から、額の差・日付の差の小さい順に 20 件
review.get('/search', async (c) => {
  const q = reviewSearchQuery.safeParse({ statementRow: c.req.query('statementRow'), expense: c.req.query('expense') })
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const { statementRow, expense } = q.data
  if (statementRow !== undefined) {
    const r = transact(c.var.db, (t) => {
      const ch = t.first(pricedStatementRow(statementRow))
      if (!ch) return t.refuse('not_found')
      return ok(t.all(searchExpensesForStatementRow(statementRow, ch.occurred_on, ch.amount)))
    })
    if (!r.ok) return c.json({ error: r.error }, 404)
    return c.json({ expenses: r.value.map((e) => ({ id: e.id, occurredOn: e.occurred_on, storeName: e.store_name, paymentMethod: e.payment_method, amount: e.amount })) })
  }
  const r = transact(c.var.db, (t) => {
    const e = t.first(personExpenseAmount(expense))
    if (!e) return t.refuse('not_found')
    return ok(t.all(searchStatementRowsForExpense(expense, e.occurred_on, e.amount)))
  })
  if (!r.ok) return c.json({ error: r.error }, 404)
  return c.json({ statementRows: r.value.map(presentStatementRow) })
})

/** 操作の相手の明細データと人の支出を読む(どちらも同じ tx の中) */
function load(t: Tx, statementRowId: number, expenseId?: number) {
  const statementRow = t.first(statementRowForAction(statementRowId))
  const expense = expenseId === undefined ? null : t.first(personExpense(expenseId))
  return { statementRow, expense }
}

/** 断りの状態の番号(表 PF の PF7・§2.2・§2.3) */
const STATUS = { not_found: 404, statement_row_without_amount: 409, statement_row_already_linked: 409, wallet_with_statement: 409, not_free: 409, no_diff: 409, changed: 409 } as const

// 明細データを人の支出に紐づける(候補を選ぶ・支出を探して足す・まとめる候補を選ぶ)。額が違ってもよい(差は表 A-3)。
// 読みから書きまでが 1 回の tx なので、読んだ後の紐づけ先の変化・支出の削除(表 VR の VR17・VR18)と自動の紐づけの断り(VR22)は起きない
review.post('/link', async (c) => {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const w = matchWindowDays(c.env)
  const by = historyBy(c)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const { statementRow, expense } = load(t, parsed.data.statementRowId, parsed.data.expenseId)
    if (!statementRow || !expense) return t.refuse('not_found')
    if (statementRow.amount === null) return t.refuse('statement_row_without_amount')
    if (originHas(statementRow.entry_origin, 'byPerson')) return t.refuse('statement_row_already_linked') // 付け替えは先に外す
    // 立て替え(支払元が人の財布)は明細データを持たない(表 PF の PF7。紐づけると家計が払った額をその人に返すため。先に支払元を直させる)
    if (expense.payment_method === WALLET) return t.refuse('wallet_with_statement')
    const matching = reconcileStatements(t, w, [statementRow.occurred_on, expense.occurred_on], {
      excludeRowIds: [statementRow.id],
      excludeExpenseIds: [expense.id],
    })
    t.run(
      linkToPerson(statementRow.id, expense.id),
      // まとめる(§2.4): 未登録の支出を消す前の内容を残す(表 EH の EH9)
      ...(statementRow.unregistered_expense_id !== null
        ? [
            // 精算済みの印を人の支出に移す(§1.25)
            carrySettlement(expense.client_request_id, statementRow.unregistered_expense_id),
            insertOrphanHistory(statementRow.unregistered_expense_id, by, now),
            deleteOrphanUnregisteredExpense(statementRow.unregistered_expense_id),
          ]
        : []),
      ...matching,
    )
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ ok: true })
})

// 「別の買い物」: 組を拒否に入れ、紐づけられていれば外す(§2.2)。読んだ後の支出の削除(表 VR の VR20)は起きない
review.post('/reject', async (c) => {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const w = matchWindowDays(c.env)
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const { statementRow, expense } = load(t, parsed.data.statementRowId, parsed.data.expenseId)
    if (!statementRow || !expense) return t.refuse('not_found')
    const linked = originHas(statementRow.entry_origin, 'byPerson') && statementRow.entry_id === expense.id
    // 外したことで支出に行が 1 つも残らなければ、その支出も自由になる(評価に重ねる)
    const freedExpense = linked ? t.first(expenseForRelease(expense.id)) : null
    const matching = reconcileStatements(t, w, [statementRow.occurred_on, expense.occurred_on], {
      freedRowIds: linked ? [statementRow.id] : [],
      extraRejections: [{ rowId: statementRow.id, expenseId: expense.id }],
      ...(freedExpense && freedExpense.n === 1
        ? {
            expense: {
              id: freedExpense.id,
              occurredOn: freedExpense.occurred_on,
              amount: freedExpense.amount,
              cardCompatible: freedExpense.card_compatible === 1,
              key: freedExpense.client_request_id,
              // 読んだだけの支出なので、書く時に読んだ版かを照らす(表 VR の VR22。突き合わせの守りは呼び手が全部移るまで残す)
              version: freedExpense.updated_at,
            },
          }
        : {}),
    })
    t.run(insertRejection(statementRow.id, expense.id, user, now), ...(linked ? [unlink(statementRow.id, expense.id)] : []), ...matching)
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ ok: true })
})

// 「どれでもない」: 今の候補を全部拒否に入れ、表 A-1(7 行 → 未登録の支出)を掛ける(§2.3)。読んだ後の候補の支出の削除(VR20)は起きない
review.post('/none', async (c) => {
  const parsed = reviewNoneBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const w = matchWindowDays(c.env)
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const { statementRow } = load(t, parsed.data.statementRowId)
    if (!statementRow) return t.refuse('not_found')
    if (statementRow.entry_id !== null || statementRow.amount === null) return t.refuse('not_free')
    const [results, rej] = t.run(freePersonExpenses(), rejectedExpensesOf(statementRow.id))
    const row = { id: statementRow.id, occurredOn: statementRow.occurred_on, amount: statementRow.amount, unregisteredExpenseId: null }
    const matcher = new Matcher(
      [row],
      results.map((e) => ({ id: e.id, occurredOn: e.occurred_on, amount: e.amount, cardCompatible: e.card_compatible === 1 })),
      rej.map((x) => ({ rowId: statementRow.id, expenseId: x.entry_id })),
      w,
    )
    const cands = matcher.candidates(row)
    const matching = reconcileStatements(t, w, [statementRow.occurred_on], {
      extraRejections: cands.map((p) => ({ rowId: statementRow.id, expenseId: p.id })),
    })
    t.run(...cands.map((p) => insertRejection(statementRow.id, p.id, user, now)), ...matching)
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ ok: true })
})

// 「明細に無い」を確認済みにする(表 A-2 の 5 行)。支出が無い・人の支出でないの正本は外部キー(受けてすぐ断る = R2 の読みに替えるまでの形)
review.post('/ack-no-statement', async (c) => {
  const parsed = reviewAckNoStatementBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    try {
      t.run(insertNoStatementAck(parsed.data.expenseId, user, now))
      return ok(null)
    } catch (e) {
      if (isAckWithoutPersonExpense(e)) return t.refuse('not_found')
      throw e
    }
  })
  if (!r.ok) return c.json({ error: r.error }, 404)
  return c.json({ ok: true })
})

// 「差あり」を「このまま」にする: 今の差を覚える。差が変わればまた出る(表 A-3)
review.post('/ack-diff', async (c) => {
  const parsed = reviewAckDiffBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const row = t.first(personExpenseDiff(parsed.data.expenseId))
    if (!row) return t.refuse('not_found')
    if (row.diff === null || row.diff === 0) return t.refuse('no_diff')
    const seen = parsed.data.diff ?? row.diff
    if (seen !== row.diff) return t.refuse('changed')
    t.run(upsertDiffAck(parsed.data.expenseId, seen, user, now))
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  return c.json({ ok: true })
})
