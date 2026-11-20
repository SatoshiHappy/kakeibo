// ホームの口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.5
import { Hono } from 'hono'
import { kindsWith } from '../../shared/kinds'
import { firstMonth, savings, type BudgetRow } from '../domain/savings'
import { soonOrder } from '../domain/stock'
import { month } from '../schemas'
import { jstDate } from '../time'
import type { AppEnv } from '../types'
import { categoryAmounts } from './master'
import { reviewItems } from './review'
import { stockOverview } from './stock'

export const home = new Hono<AppEnv>()

home.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const db = c.env.DB
  const thisMonth = jstDate().slice(0, 7)
  const [categories, drafts, review, stock, saved] = await Promise.all([
    categoryAmounts(db, { start: `${m.data}-01`, months: 1 }, m.data),
    // 下書き = どの支出からも指されないレシート(§1.0)
    db.prepare('SELECT count(*) AS n FROM receipts r WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_id = r.id)').first<{ n: number }>(),
    reviewItems(db, Number(c.env.MATCH_WINDOW_DAYS)),
    stockOverview(db, new Date()),
    // 浮いた額(§4.13): 今月を見ているときだけ読む(表 X の X5 は出さない)
    m.data === thisMonth ? readSavings(db, thisMonth) : null,
  ])
  const soon = stock.filter((s) => s.status?.state === 'soon').sort((a, b) => soonOrder({ id: a.id, status: a.status! }, { id: b.id, status: b.status! }))
  return c.json({
    month: m.data,
    categories,
    draftCount: drafts!.n,
    reviewCount: review.length,
    savings: saved,
    stockSoon: soon.map((s) => ({ id: s.id, name: s.name, quantity: s.quantity, forecast: s.status!.forecast })),
  })
})

/**
 * 毎月変わる費目の予算の行と、貯蓄から引く種類の今月の終わりまでの支出の和を読み、
 * 予算を入れた最初の月から今月までの月ごとの毎月変わる支出を読む(§4.13・表 Z)
 */
async function readSavings(db: D1Database, thisMonth: string) {
  // 毎月変わる支出の種類・貯蓄から引く種類(表 M)
  const monthly = JSON.stringify(kindsWith('monthly'))
  const [{ results: budgets }, withdrawn] = await Promise.all([
    db
      .prepare('SELECT b.category_id AS categoryId, b.from_month AS fromMonth, b.amount FROM budgets b JOIN categories c ON c.id = b.category_id WHERE c.kind IN (SELECT value FROM json_each(?))')
      .bind(monthly)
      .all<BudgetRow>(),
    // Z3: 先の月の支出は起きない(口が断る)が、読む範囲も今月の終わりまでにする
    db
      .prepare(
        `SELECT COALESCE(SUM(i.amount), 0) AS amount
         FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
         WHERE c.kind IN (SELECT value FROM json_each(?)) AND e.spent_on < date(?, '+1 month')`,
      )
      .bind(JSON.stringify(kindsWith('withdraw')), `${thisMonth}-01`)
      .first<{ amount: number }>(),
  ])
  const first = firstMonth(budgets)
  if (first === null) return savings(budgets, null, new Map(), withdrawn!.amount, thisMonth)
  const { results: spent } = await db
    .prepare(
      `SELECT substr(e.spent_on, 1, 7) AS month, SUM(i.amount) AS amount
       FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
       WHERE c.kind IN (SELECT value FROM json_each(?)) AND e.spent_on >= ? AND e.spent_on < date(?, '+1 month')
       GROUP BY month`,
    )
    .bind(monthly, `${first}-01`, `${thisMonth}-01`)
    .all<{ month: string; amount: number }>()
  return savings(budgets, first, new Map(spent.map((r) => [r.month, r.amount])), withdrawn!.amount, thisMonth)
}
