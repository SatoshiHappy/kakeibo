// ホームの口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.5
import { Hono } from 'hono'
import { matchWindowDays } from '../services/reconcile'
import { savings } from '../domain/savings'
import { soonOrder } from '../domain/stock'
import { month } from '../../shared/contracts/inputs'
import { draftCount } from '../db/reads/home'
import { first } from '../db/run'
import { jstDate } from '../../shared/dates'
import type { AppEnv } from '../types'
import { itemCategoryAmounts } from '../services/itemCategories'
import { reviewItems } from '../services/review'
import { readSavingsMonths } from '../services/savings'
import { stockOverview } from '../services/stock'

export const home = new Hono<AppEnv>()

home.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const db = c.var.db
  const thisMonth = jstDate().slice(0, 7)
  const [itemCategories, drafts, review, stock, saved] = await Promise.all([
    itemCategoryAmounts(db, { start: `${m.data}-01`, months: 1 }, m.data),
    first(db, draftCount()),
    reviewItems(db, matchWindowDays(c.env)),
    stockOverview(db, new Date()),
    // へそくり(§4.13): 今月を見ているときだけ読む(表 X の X5 は出さない)
    m.data === thisMonth ? readSavingsMonths(db, thisMonth).then(savings) : null,
  ])
  const soon = stock.filter((s) => s.status?.state === 'soon').sort((a, b) => soonOrder({ id: a.id, status: a.status! }, { id: b.id, status: b.status! }))
  return c.json({
    month: m.data,
    itemCategories,
    draftCount: drafts!.n,
    reviewCount: review.length,
    savings: saved,
    stockSoon: soon.map((s) => ({ id: s.id, name: s.name, quantity: s.quantity, forecast: s.status!.forecast })),
  })
})
