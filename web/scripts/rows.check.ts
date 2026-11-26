// 行の schema を本番の写しで確かめる(基盤 §8.1)。`npm run backup:d1` が書き出した .sql を手元の SQLite(node:sqlite)に戻し、
// 層(worker/db/)の全部の読む文を流して、結果の行を schema に通す。失敗 0 件で通る。
// 本番の写しは家族の記録なので、リポジトリと npm test に入れず手で走らせる:
//   ROWS_BACKUP=~/backups/kakeibo/d1_<日時>.sql npm run check:rows
// 1. 画面の GET の口を、写しにある全部の月・id で呼ぶ(口の組み立てごと確かめる)
// 2. 1 で流れなかった読む文(書く口だけが使う確かめ)を、写しの値を渡して直接流す
// 3. 1・2 のどちらでも流れなかった読む文が残れば落とす(全部の読む文を通したことを確かめる)
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { expect, it } from 'vitest'
import * as statementRows from '../worker/db/statement_rows'
import * as itemCategories from '../worker/db/item_categories'
import * as itemCategoryKinds from '../worker/db/item_category_kinds'
import * as expenseRows from '../worker/db/entries'
import * as items from '../worker/db/items'
import * as matchRejections from '../worker/db/match_rejections'
import * as paymentMethods from '../worker/db/payment_methods'
import * as pushSubscriptions from '../worker/db/push_subscriptions'
import * as readsExpenses from '../worker/db/reads/expenses'
import * as readsReconcile from '../worker/db/reads/reconcile'
import * as readsRecurring from '../worker/db/reads/recurring'
import * as readsReview from '../worker/db/reads/review'
import * as readsStatements from '../worker/db/reads/statements'
import * as receiptImages from '../worker/db/receipt_images'
import * as receiptsRows from '../worker/db/receipts'
import * as recurringRows from '../worker/db/recurring_entries'
import { ADVANCE_OWNER_SQL, BY_PERSON_ORIGINS } from '../worker/db/parts'
import { allStatements, run, type Read } from '../worker/db/run'
import * as stockItems from '../worker/db/stock_items'
import * as stockMoves from '../worker/db/stock_moves'
import * as users from '../worker/db/users'
import * as assets from '../worker/db/assets'
import * as contributionAmounts from '../worker/db/contribution_amounts'
import * as contributionPayments from '../worker/db/contribution_payments'
import * as readsContributions from '../worker/db/reads/contributions'
import * as readsAccount from '../worker/db/reads/account'
import * as weddingFund from '../worker/db/wedding_fund_amounts'
import * as assetBalances from '../worker/db/asset_balances'
import { contributions } from '../worker/routes/contributions'
import { expenseForm } from '../worker/routes/expenseForm'
import { expenses } from '../worker/routes/expenses'
import { home } from '../worker/routes/home'
import { master } from '../worker/routes/master'
import { receipts } from '../worker/routes/receipts'
import { recurring } from '../worker/routes/recurring'
import { review } from '../worker/routes/review'
import { statements } from '../worker/routes/statements'
import { stock } from '../worker/routes/stock'
import type { AppEnv } from '../worker/types'

const isRead = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql)

/** D1 の prepare・bind・batch を node:sqlite で真似る(読む文だけ。流した文を seen に残す) */
function d1Over(sqlite: DatabaseSync, seen: Set<string>) {
  type Stmt = { sql: string; binds: unknown[]; bind: (...b: unknown[]) => Stmt }
  const stmt = (sql: string, binds: unknown[] = []): Stmt => ({ sql, binds, bind: (...b) => stmt(sql, b) })
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Stmt[]) =>
      stmts.map((s) => {
        if (!isRead(s.sql)) throw new Error(`書く文は流さない: ${s.sql.slice(0, 60)}`)
        seen.add(s.sql)
        return { results: sqlite.prepare(s.sql).all(...(s.binds as (string | number | null)[])), meta: { changes: 0, last_row_id: 0 } }
      }),
  } as unknown as D1Database
}

it('本番の写しで、全部の読む文の結果が行の schema に通る', async () => {
  const path = process.env.ROWS_BACKUP?.replace(/^~/, process.env.HOME ?? '~')
  if (!path) throw new Error('ROWS_BACKUP に npm run backup:d1 が書き出した .sql(_raw でない方)を渡す')
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(`BEGIN;\n${readFileSync(path, 'utf8')}\nCOMMIT;`) // 写しの PRAGMA defer_foreign_keys も取引の中だけ効く
  // 写しの後の移行を当てる(写しは移行の前の形のことがある。当てた移行は写しの d1_migrations にある)
  const applied = new Set((sqlite.prepare('SELECT name FROM d1_migrations').all() as { name: string }[]).map((r) => r.name))
  const migrationsDir = new URL('../migrations/', import.meta.url).pathname
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) if (!applied.has(f)) sqlite.exec(`BEGIN;\n${readFileSync(`${migrationsDir}${f}`, 'utf8')}\nCOMMIT;`) // 移行の PRAGMA defer_foreign_keys は取引の中だけ効く(D1 の移行は取引で流れる)
  const seen = new Set<string>()
  const db = d1Over(sqlite, seen)
  const q = <T>(sql: string) => sqlite.prepare(sql).all() as T[]

  // 1. GET の口
  const failures: string[] = []
  const api = new Hono<AppEnv>()
  // 入口(worker/auth.ts)の代わり: 世帯の D1 と、写しの最初の利用者を渡す(支払元の選択肢の並びがログインした人を見る)
  const firstUser = q<{ id: number; email: string; display_name: string }>('SELECT id, email, display_name FROM users ORDER BY id LIMIT 1')[0] ?? { id: 0, email: '', display_name: '' }
  api.use(async (c, next) => {
    c.set('db', db)
    c.set('user', firstUser)
    await next()
  })
  api.route('/receipts', receipts).route('/expenses', expenses).route('/statements', statements).route('/review', review)
  api.route('/stock', stock).route('/recurring', recurring).route('/home', home).route('/expense-form', expenseForm).route('/contributions', contributions).route('/', master)
  api.onError((err, c) => {
    failures.push(`${c.req.path}${new URL(c.req.url).search}: ${err.message.slice(0, 500)}`)
    return c.json({ error: 'internal' }, 500)
  })
  const env = { DB: db, MATCH_WINDOW_DAYS: '30', VAPID_PUBLIC_KEY: '' }
  const get = async (path: string) => {
    const res = await api.request(path, {}, env)
    if (res.status !== 200 && !failures.some((f) => f.startsWith(path))) failures.push(`${path}: ${res.status} ${await res.text()}`)
  }
  const months = q<{ m: string }>(`SELECT DISTINCT substr(occurred_on, 1, 7) AS m FROM entries ORDER BY m`).map((r) => r.m)
  const thisMonth = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)
  if (!months.includes(thisMonth)) months.push(thisMonth)
  const years = [...new Set(months.map((m) => m.slice(0, 4)))]
  const expenseIds = q<{ id: number }>("SELECT id FROM entries WHERE kind = 'expense' ORDER BY id").map((r) => r.id)
  const receiptIds = q<{ id: number }>('SELECT id FROM receipts ORDER BY id').map((r) => r.id)
  const statementRowIds = q<{ id: number }>('SELECT id FROM statement_rows WHERE amount IS NOT NULL ORDER BY id').map((r) => r.id)
  for (const m of months) {
    await get(`/home?month=${m}`)
    await get(`/expenses?month=${m}`)
    await get(`/prefs?month=${m}`)
    await get(`/summary?month=${m}`)
  }
  for (const y of years) await get(`/summary/totals?year=${y}`)
  await get('/summary/totals')
  await get(`/summary/trend?from=${months[0]}&to=${months[months.length - 1]}`)
  for (const id of expenseIds) {
    await get(`/expenses/${id}`)
    await get(`/expense-form?expense=${id}`)
  }
  for (const id of receiptIds) {
    await get(`/receipts/${id}`)
    await get(`/expense-form?receipt=${id}`)
  }
  for (const id of statementRowIds) await get(`/review/search?statementRow=${id}`)
  // 支出から明細データを探すのは立て替えでない支出だけ(立て替えは 404 = 表 PF の PF7)
  const searchableIds = q<{ id: number }>(`SELECT e.id FROM entries e WHERE e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND ${ADVANCE_OWNER_SQL} IS NULL ORDER BY e.id`).map((r) => r.id)
  for (const id of searchableIds) await get(`/review/search?expense=${id}`)
  for (const path of ['/receipts', '/review', '/stock', '/recurring', '/statements', '/payment-methods', '/item-categories', '/contributions']) await get(path)

  // 2. 書く口だけが使う読む文を、写しの値で直接流す
  const one = <T>(sql: string) => q<T>(sql)[0]
  const direct: Read[] = []
  const span = one<{ a: string | null; b: string | null }>('SELECT MIN(occurred_on) AS a, MAX(occurred_on) AS b FROM entries')
  const usedSpan = one<{ a: string | null; b: string | null }>('SELECT MIN(occurred_on) AS a, MAX(occurred_on) AS b FROM statement_rows')
  const from = [span?.a, usedSpan?.a].filter((v): v is string => !!v).sort()[0] ?? '2000-01-01'
  const to = [span?.b, usedSpan?.b].filter((v): v is string => !!v).sort().at(-1) ?? '2100-12-31'
  for (const u of q<{ email: string }>('SELECT email FROM users')) direct.push(users.userByEmail(u.email))
  for (const k of q<{ code: string }>('SELECT code FROM item_category_kinds')) direct.push(itemCategoryKinds.kindExists(k.code))
  for (const p of q<{ code: string }>('SELECT code FROM payment_methods')) direct.push(paymentMethods.cardCompatibleOf(p.code), paymentMethods.methodExists(p.code), paymentMethods.methodForPaidFrom(p.code))
  for (const a of [...q<{ id: number }>('SELECT id FROM assets'), { id: 0 }]) direct.push(assets.assetForPaidFrom(a.id))
  direct.push(contributionPayments.contributionPayments(), contributionAmounts.contributionAmounts(), readsContributions.advances(), users.members())
  direct.push(itemCategories.itemCategoryRetirements(), itemCategories.itemCategoryIds(), stockItems.stockRetirements(), stockItems.activeStockItems())
  direct.push(itemCategories.activeItemCategoriesExceptKinds(['savings']), pushSubscriptions.listSubscriptions(), expenseRows.firstOccurredOn(), readsReview.freePersonExpenses())
  for (const c of q<{ id: number }>('SELECT id FROM item_categories')) direct.push(itemCategories.itemCategoryState(c.id))
  for (const s of q<{ id: number; name: string }>('SELECT id, name FROM stock_items')) direct.push(stockItems.stockRetiredAt(s.id), stockItems.stockItemIdByName(s.name))
  for (const r of q<{ id: number; client_request_id: string }>('SELECT id, client_request_id FROM receipts')) {
    direct.push(receiptsRows.receiptIdByRequest(r.client_request_id), receiptImages.storedImageKey(r.id, 1), readsExpenses.receiptForSave(r.id))
  }
  for (const e of q<{ id: number; client_request_id: string }>('SELECT id, client_request_id FROM entries')) {
    direct.push(statementRows.countStatementRowsOfExpense(e.id), statementRows.occurredOnOfExpenseStatementRows(e.id), expenseRows.expenseCreatedByRequest(e.client_request_id))
    direct.push(expenseRows.expenseForEdit(e.id), expenseRows.personExpense(e.id), items.itemRefsOfExpense(e.id), items.itemCategory(e.id, 1))
    direct.push(readsReview.expenseForRelease(e.id), readsReview.personExpenseDiff(e.id), readsReview.personExpenseAmount(e.id))
  }
  // 行が無い表でも文は 1 回流す(無い値で 0 行。schema に通す行は無いが、文が流れることを確かめる)
  for (const c of [...q<{ id: number }>('SELECT id FROM statement_rows'), { id: 0 }]) {
    direct.push(statementRows.pricedStatementRow(c.id), statementRows.statementRowForAction(c.id), matchRejections.rejectedExpensesOf(c.id), readsReview.searchExpensesForStatementRow(c.id, from, 0))
  }
  for (const b of [...q<{ billing_month: string }>('SELECT DISTINCT billing_month FROM statement_imports'), { billing_month: '' }]) direct.push(statementRows.rowsOfBillingMonth('rakuten_card', b.billing_month))
  for (const s of [...q<{ client_request_id: string }>('SELECT client_request_id FROM statement_imports'), { client_request_id: '' }]) direct.push(readsStatements.importDestinations(s.client_request_id))
  for (const r of q<{ id: number; client_request_id: string }>('SELECT id, client_request_id FROM recurring_entries')) {
    direct.push(recurringRows.recurringIdByRequest(r.client_request_id), recurringRows.recurringState(r.id), recurringRows.activeRecurringState(r.id), recurringRows.recurringVersion(r.id))
  }
  for (const m of q<{ id: number; stock_item_id: number }>('SELECT id, stock_item_id FROM stock_moves')) direct.push(stockMoves.useMove(m.stock_item_id, m.id))
  direct.push(readsReconcile.reconcileRows(from, to, -1, []), readsReconcile.freeExpensesInRange(from, to), readsReconcile.rejectionsInRange(from, to))
  direct.push(readsRecurring.dueRecurring('2100-12-31'))
  // 口座の内訳(表 AB)。写しに残高の更新が無ければホームの口が読まないので、直接流す
  direct.push(readsContributions.extras(['extra']), weddingFund.weddingFundAmounts(), assetBalances.latestHouseholdBalance())
  direct.push(readsAccount.paymentTimes(), readsAccount.bankExpensesAfter('2000-01-01'), readsAccount.cardExpensesByBilling('2000-01'), readsAccount.spentOfKindsUntil(['wedding'], to))
  direct.push(readsAccount.carriedReserve(['variable'], thisMonth), readsAccount.monthRestNotCarried(['variable'], thisMonth), readsAccount.fixedAheadThisMonth(['fixed'], '2000-01-01', '2100-12-31'))
  for (const r of direct) {
    try {
      await run(db, r)
    } catch (e) {
      failures.push(`${r.sql.slice(0, 80).replace(/\s+/g, ' ')}: ${(e as Error).message.slice(0, 500)}`)
    }
  }

  // 3. どちらでも流れなかった読む文
  const missed = allStatements().filter((sql) => isRead(sql) && !seen.has(sql))
  console.log(`読む文 ${allStatements().filter(isRead).length} 個を流した。口の呼び出しと直接の流しで失敗 ${failures.length} 件`)
  expect({ failures, missed: missed.map((s) => s.slice(0, 80).replace(/\s+/g, ' ')) }).toEqual({ failures: [], missed: [] })
}, 600_000)
