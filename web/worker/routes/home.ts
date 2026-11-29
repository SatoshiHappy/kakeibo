// ホームの口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.5
import { Hono } from 'hono'
import { matchWindowDays } from '../services/reconcile'
import { soonOrder, type StockStatus } from '../domain/stock'
import { month } from '../../shared/contracts/inputs'
import { draftCount } from '../db/reads/home'
import { transactOk } from '../db/run'
import { jstDate } from '../../shared/dates'
import type { AppEnv } from '../types'
import { itemCategoryAmounts } from '../services/itemCategories'
import { reviewItems } from '../services/review'
import { readAccount } from '../services/account'
import { stockOverview } from '../services/stock'
import { must } from '../../shared/must'

export const home = new Hono<AppEnv>()

home.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const thisMonth = jstDate().slice(0, 7)
  const w = matchWindowDays(c.env)
  const now = new Date()
  const { itemCategories, drafts, review, stock, acct } = transactOk(c.var.db, (t) => ({
    itemCategories: itemCategoryAmounts(t, { start: `${m.data}-01`, months: 1 }, m.data),
    drafts: t.first(draftCount()),
    review: reviewItems(t, w),
    stock: stockOverview(t, now),
    // 口座の内訳(表 AB): 今月を見ているときだけ読む
    acct: m.data === thisMonth ? readAccount(t) : null,
  }))
  const soon = stock.filter((s): s is typeof s & { status: StockStatus } => s.status?.state === 'soon').sort((a, b) => soonOrder(a, b))
  return c.json({
    month: m.data,
    itemCategories,
    draftCount: must(drafts, 'COUNT は 1 行を返す').n,
    reviewCount: review.length,
    account: acct,
    stockSoon: soon.map((s) => ({ id: s.id, name: s.name, quantity: s.quantity, forecast: s.status.forecast })),
  })
})
