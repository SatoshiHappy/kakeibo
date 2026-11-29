// 確かめる一覧と、一覧での人の操作。正本: docs/設計/データと照合.md 表 A-2・表 A-3・表 L・§2.2〜§2.4
import { WALLET } from '../domain/paidFrom'
import { Hono, type Context } from 'hono'
import { originHas } from '../../shared/origins'
import { Matcher } from '../domain/match'
import { reconcileStatements, retryOnStaleAutoLink, matchWindowDays } from '../services/reconcile'
import { changed, refusedResponse } from '../http/refused'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { reviewAckDiffBody, reviewAckNoStatementBody, reviewNoneBody, reviewPairBody, reviewSearchQuery } from '../../shared/contracts/inputs'
import { statementRowForAction, linkToPerson, pricedStatementRow, refuseUnlinked, unlink } from '../db/statement_rows'
import { upsertDiffAck } from '../db/diff_acks'
import { deleteOrphanUnregisteredExpense, isChangedAfterRead, personExpense } from '../db/entries'
import { insertRejection, rejectedExpensesOf } from '../db/match_rejections'
import { insertNoStatementAck } from '../db/no_statement_acks'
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
import { all, first, run, transactOk, type Db } from '../db/run'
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
  const db = c.var.db
  if (q.data.statementRow !== undefined) {
    const ch = await first(db, pricedStatementRow(q.data.statementRow))
    if (!ch) return c.json({ error: 'not_found' }, 404)
    const results = await all(db, searchExpensesForStatementRow(q.data.statementRow, ch.occurred_on, ch.amount))
    return c.json({
      expenses: results.map((e) => ({ id: e.id, occurredOn: e.occurred_on, storeName: e.store_name, paymentMethod: e.payment_method, amount: e.amount })),
    })
  }
  const e = await first(db, personExpenseAmount(q.data.expense))
  if (!e) return c.json({ error: 'not_found' }, 404)
  const results = await all(db, searchStatementRowsForExpense(q.data.expense, e.occurred_on, e.amount))
  return c.json({ statementRows: results.map(presentStatementRow) })
})

async function load(db: Db, statementRowId: number, expenseId?: number) {
  const statementRow = await first(db, statementRowForAction(statementRowId))
  const expense = expenseId === undefined ? null : await first(db, personExpense(expenseId))
  return { statementRow, expense }
}

// 明細データを人の支出に紐づける(候補を選ぶ・支出を探して足す・まとめる候補を選ぶ)。額が違ってもよい(差は表 A-3)。
// 自動の紐づけが読んだ後の変化で断られたら 1 回やり直す(表 VR の VR22・VR23)
review.post('/link', (c) => retryOnStaleAutoLink(() => link(c), () => changed(c)))
async function link(c: Context<AppEnv>) {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const { statementRow, expense } = await load(db, parsed.data.statementRowId, parsed.data.expenseId)
  if (!statementRow || !expense) return c.json({ error: 'not_found' }, 404)
  if (statementRow.amount === null) return c.json({ error: 'statement_row_without_amount' }, 409)
  if (originHas(statementRow.entry_origin, 'byPerson')) return c.json({ error: 'statement_row_already_linked' }, 409) // 付け替えは先に外す
  // 立て替え(支払元が人の財布)は明細データを持たない(表 PF の PF7。紐づけると家計が払った額をその人に返すため。先に支払元を直させる)
  if (expense.payment_method === WALLET) return c.json({ error: 'wallet_with_statement' }, 409)
  const writes = [
    linkToPerson(statementRow.id, expense.id, statementRow.unregistered_expense_id),
    // 読んだ後に明細データの紐づけ先が変わっていた(0 行)なら batch ごと断る(表 VR の VR17。後の掛け直しを読んだときの紐づけで書かない)
    refuseUnlinked(statementRow.id, expense.id),
    // まとめる(§2.4): 未登録の支出を消す前の内容を残す(表 EH の EH9)
    ...(statementRow.unregistered_expense_id !== null
      ? [
          // 精算済みの印を人の支出に移す(§1.25)
          carrySettlement(expense.client_request_id, statementRow.unregistered_expense_id),
          insertOrphanHistory(statementRow.unregistered_expense_id, historyBy(c), nowIso()),
          deleteOrphanUnregisteredExpense(statementRow.unregistered_expense_id),
        ]
      : []),
  ]
  const matching = await reconcileStatements(db, c.env, [statementRow.occurred_on, expense.occurred_on], {
    excludeRowIds: [statementRow.id],
    excludeExpenseIds: [expense.id],
  })
  try {
    await run(db, ...writes, ...matching)
  } catch (e) {
    // 読んだ後に、明細データの紐づけ先が変わった・支出が消された・この支出かほかの支出の支払元と紐づけが変わった(表 PF の PF7)= VR17・VR18
    if (isChangedAfterRead(e)) return refusedResponse(c, personExpense(expense.id))
    throw e
  }
  return c.json({ ok: true })
}

// 「別の買い物」: 組を拒否に入れ、紐づけられていれば外す(§2.2)
review.post('/reject', (c) => retryOnStaleAutoLink(() => reject(c), () => changed(c)))
async function reject(c: Context<AppEnv>) {
  const parsed = reviewPairBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const user = c.get('user')
  const { statementRow, expense } = await load(db, parsed.data.statementRowId, parsed.data.expenseId)
  if (!statementRow || !expense) return c.json({ error: 'not_found' }, 404)
  const linked = originHas(statementRow.entry_origin, 'byPerson') && statementRow.entry_id === expense.id
  const writes = [insertRejection(statementRow.id, expense.id, user.id, nowIso()), ...(linked ? [unlink(statementRow.id, expense.id)] : [])]
  // 外したことで支出に行が 1 つも残らなければ、その支出も自由になる(評価に重ねる)
  const freedExpense = linked ? await first(db, expenseForRelease(expense.id)) : null
  const matching = await reconcileStatements(db, c.env, [statementRow.occurred_on, expense.occurred_on], {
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
            // 読んだだけの支出なので、書く時に読んだ版かを照らす(表 VR の VR22)
            version: freedExpense.updated_at,
          },
        }
      : {}),
  })
  try {
    await run(db, ...writes, ...matching)
  } catch (e) {
    if (isChangedAfterRead(e)) return refusedResponse(c, personExpense(expense.id)) // VR20
    throw e
  }
  return c.json({ ok: true })
}

// 「どれでもない」: 今の候補を全部拒否に入れ、表 A-1(7 行 → 未登録の支出)を掛ける(§2.3)
review.post('/none', (c) => retryOnStaleAutoLink(() => none(c), () => changed(c)))
async function none(c: Context<AppEnv>) {
  const parsed = reviewNoneBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const user = c.get('user')
  const { statementRow } = await load(db, parsed.data.statementRowId)
  if (!statementRow) return c.json({ error: 'not_found' }, 404)
  if (statementRow.entry_id !== null || statementRow.amount === null) return c.json({ error: 'not_free' }, 409)
  const w = matchWindowDays(c.env)
  const [results, rej] = await run(db, freePersonExpenses(), rejectedExpensesOf(statementRow.id))
  const matcher = new Matcher(
    [{ id: statementRow.id, occurredOn: statementRow.occurred_on, amount: statementRow.amount, unregisteredExpenseId: null }],
    results.map((e) => ({ id: e.id, occurredOn: e.occurred_on, amount: e.amount, cardCompatible: e.card_compatible === 1 })),
    rej.map((r) => ({ rowId: statementRow.id, expenseId: r.entry_id })),
    w,
  )
  const cands = matcher.candidates({ id: statementRow.id, occurredOn: statementRow.occurred_on, amount: statementRow.amount, unregisteredExpenseId: null })
  const now = nowIso()
  const writes = cands.map((p) => insertRejection(statementRow.id, p.id, user.id, now))
  const matching = await reconcileStatements(db, c.env, [statementRow.occurred_on], {
    extraRejections: cands.map((p) => ({ rowId: statementRow.id, expenseId: p.id })),
  })
  try {
    await run(db, ...writes, ...matching)
  } catch (e) {
    // 読んだ後に候補の支出が消された(拒否の行の外部キー)など。明細データは消さないので、読み直しの規則では 409 changed(VR20)
    if (isChangedAfterRead(e)) return changed(c)
    throw e
  }
  return c.json({ ok: true })
}

// 「明細に無い」を確認済みにする(表 A-2 の 5 行)
review.post('/ack-no-statement', async (c) => {
  const parsed = reviewAckNoStatementBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  try {
    await run(c.var.db, insertNoStatementAck(parsed.data.expenseId, c.get('user').id, nowIso()))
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
  const db = c.var.db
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
