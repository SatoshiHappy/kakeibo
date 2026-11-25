// 商品カテゴリ・予算・決済方法・集計の口。正本: docs/仕様/要求.md の集計・docs/設計/データと照合.md §1.3・§1.4・§4
import { Hono } from 'hono'
import { kindRule, kindsWith } from '../../shared/kinds'
import { jstDate, nowIso } from '../time'
import { budgetBody, itemCategoryOrderBody, createItemCategoryBody, month, totalsQuery, trendQuery, updateItemCategoryBody } from '../../shared/contracts/inputs'
import type { AppEnv } from '../types'
import { savings as savingsOf } from '../domain/savings'
import { readSavingsMonths } from './savings'
import { clearBudgetOnChange, upsertBudget } from '../db/budgets'
import { itemCategoryIds, itemCategoryNames, itemCategoryState, insertItemCategory, setSortOrder, updateItemCategory } from '../db/item_categories'
import { kindExists } from '../db/item_category_kinds'
import { firstOccurredOn } from '../db/entries'
import { methodLabels } from '../db/payment_methods'
import { paidFromChoices, paidFromReads } from './paidFrom'
import { itemCategoriesWithRole } from '../db/reads/expenses'
import { itemCategoryAmountRows, itemCategoryPrefs, trendPoints } from '../db/reads/master'
import { all, first, run } from '../db/run'

export const master = new Hono<AppEnv>()

// 外の AI の道具の一覧: 支払元の選択肢(表 PF)と、過去の支出が持つ決済方法の名前
master.get('/payment-methods', async (c) => {
  const [paymentMethods, selectable, walletRows] = await run(c.var.db, methodLabels(), ...paidFromReads())
  return c.json({ paymentMethods, paidFrom: paidFromChoices(selectable, walletRows, c.get('user').id).paidFrom })
})

master.get('/item-categories', async (c) => {
  const results = await all(c.var.db, itemCategoriesWithRole())
  return c.json({ itemCategories: results.map((r) => ({ ...r, retired: r.retired === 1 })) })
})

master.post('/item-categories', async (c) => {
  const parsed = createItemCategoryBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  // 種類の値は参照の表 category_kinds が正本(§1.3)。書く前に確かめ、無ければ 400(結果の優先順は §1.3)
  if (!(await first(c.var.db, kindExists(parsed.data.kind)))) return c.json({ error: 'invalid_kind' }, 400)
  try {
    const [res] = await run(c.var.db, insertItemCategory(parsed.data.name, parsed.data.kind))
    return c.json({ id: res.lastRowId }, 201)
  } catch (e) {
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    throw e
  }
})

// 商品カテゴリの並びを入れ直す(§4.11)。ids = すべての商品カテゴリ(やめた商品カテゴリを含む)を新しい並びで 1 回ずつ。1 つの batch で書く。
// 結果の優先順: 体の形・同じ id の重なり 400 → 今の商品カテゴリの組と違う 409 order_mismatch(画面の一覧が古い)
master.put('/item-categories/order', async (c) => {
  const parsed = itemCategoryOrderBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const ids = parsed.data.ids
  const now = new Set((await all(db, itemCategoryIds())).map((r) => r.id))
  if (now.size !== ids.length || ids.some((id) => !now.has(id))) return c.json({ error: 'order_mismatch' }, 409)
  await run(db, ...ids.map((id, i) => setSortOrder(id, i + 1)))
  return c.json({ ids })
})

// 名前・並び・種類を変える・やめる/戻す(§1.3)。規則が指す商品カテゴリはやめられない(トリガー。BEFORE UPDATE なので名前の UNIQUE より先に当たる)
master.patch('/item-categories/:id{[0-9]+}', async (c) => {
  const parsed = updateItemCategoryBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const db = c.var.db
  const id = Number(c.req.param('id'))
  const b = parsed.data
  if (b.kind !== undefined && !(await first(db, kindExists(b.kind)))) return c.json({ error: 'invalid_kind' }, 400)
  // やめる・種類を変える = その月(日本時間)から予算なし(§1.4 の「この月から予算なし」の行を書く)。前の月は当時の予算のまま。戻しても予算は戻らない
  // (種類を変えたときも書くのは、予算は変動費の商品カテゴリだけが持ち、固定費・特別費から戻したときに前の予算が出てこないように。§4.11)。
  // 書くかは書く時の状態で決めるので、書き換える文の前に置く
  try {
    const [, res] = await run(
      db,
      clearBudgetOnChange(id, jstDate().slice(0, 7), { retire: b.retired === true, kind: b.kind ?? null }),
      updateItemCategory(id, b, nowIso()),
    )
    if (res.changes === 0) return c.json({ error: 'not_found' }, 404)
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (msg.includes('UNIQUE constraint failed')) return c.json({ error: 'duplicate_name' }, 409)
    if (msg.includes('system category cannot be retired')) return c.json({ error: 'system_category' }, 409)
    if (msg.includes('category used by recurring expense')) return c.json({ error: 'used_by_recurring' }, 409)
    throw e
  }
  return c.json({ id })
})

// 商品カテゴリと予算の画面(データと照合 §4.11): やめた商品カテゴリも返し、その月に効く予算を添える
master.get('/prefs', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const results = await all(c.var.db, itemCategoryPrefs(m.data))
  return c.json({
    month: m.data,
    itemCategories: results.map((r) => ({ ...r, retired: r.retired === 1 })),
  })
})

// 予算: ある月から効く額を入れる。null は「この月から予算なし」(§1.4)
master.put('/budgets', async (c) => {
  const parsed = budgetBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  // 予算は変動費の種類(表 M の monthly)だけ(固定費・特別費は比べない。§4.11・2026-11-17 ユーザー回答)・やめた商品カテゴリは持たない(やめた月から予算なし = §1.4)。
  // 表 VR の VR25〜VR28。結果の優先順: 体 → 商品カテゴリが無い → やめた → 種類 → 書く時の照らし
  const cat = await first(c.var.db, itemCategoryState(b.itemCategoryId))
  if (!cat) return c.json({ error: 'invalid_item_category' }, 400)
  if (cat.retired_at !== null) return c.json({ error: 'retired_item_category' }, 409)
  if (!kindRule(cat.kind).monthly) return c.json({ error: 'budget_not_variable' }, 409)
  const [res] = await run(c.var.db, upsertBudget(b.itemCategoryId, b.fromMonth, b.amount, kindsWith('monthly')))
  if (res.changes === 0) return c.json({ error: 'changed' }, 409)
  return c.json({ ok: true })
})

/**
 * 商品カテゴリごとの額(§4.2・§4.4)。期間は [start, start の months か月後)、range が null なら通算。budgetMonth を渡せばその月に効く予算も付ける。
 * やめた商品カテゴリは額が 0 でないか、budgetMonth に効く予算があるときだけ返す。種類で合計を分けるのは画面(表 G・表 H)。
 */
export async function itemCategoryAmounts(db: D1Database, range: { start: string; months: 1 | 12 } | null, budgetMonth: string | null) {
  const results = await all(db, itemCategoryAmountRows(range, budgetMonth))
  // やめた商品カテゴリは、額が 0 でないか、その月に効く予算があるときだけ返す(やめる前の月の予算の計を変えない。§4.2)
  return results
    .filter((r) => r.retired === 0 || r.amount !== 0 || r.budget !== null)
    .map((r) => ({ itemCategoryId: r.itemCategoryId, name: r.name, kind: r.kind, amount: r.amount, ...(budgetMonth ? { budget: r.budget } : {}) }))
}

// 月の商品カテゴリ別の合計と予算(円グラフ・予算との比較。§4.2)
master.get('/summary', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  return c.json({ month: m.data, itemCategories: await itemCategoryAmounts(c.var.db, { start: `${m.data}-01`, months: 1 }, m.data) })
})

// 商品カテゴリごとの総計(§4.4): year を渡せばその年、渡さなければ通算
master.get('/summary/totals', async (c) => {
  const q = totalsQuery.safeParse({ year: c.req.query('year') })
  if (!q.success) return c.json({ error: 'invalid_year' }, 400)
  const year = q.data.year
  const range = year === undefined ? null : ({ start: `${year}-01-01`, months: 12 } as const)
  // firstYear: 記録のいちばん古い年(画面が去年より前の年を選べるように。記録が無ければ null)
  const [itemCategories, oldest] = await Promise.all([itemCategoryAmounts(c.var.db, range, null), first(c.var.db, firstOccurredOn())])
  return c.json({ year: year === undefined ? null : Number(year), firstYear: oldest?.d ? Number(oldest.d.slice(0, 4)) : null, itemCategories })
})

// 月ごとの商品カテゴリ別の合計(積み上げ折れ線。月をまたいで累計しない。§4.1)。種類で分けるのは画面(表 G)
master.get('/summary/trend', async (c) => {
  const q = trendQuery.safeParse({ from: c.req.query('from'), to: c.req.query('to') })
  if (!q.success || q.data.from > q.data.to) return c.json({ error: 'invalid_range' }, 400)
  const results = await all(c.var.db, trendPoints(q.data.from, q.data.to))
  // 推移の画面を 1 回で出す(データと照合 §4.1): 最後の月の §4.2(表 G の予算)と商品カテゴリの名前
  const [lastMonth, names, saved] = await Promise.all([
    itemCategoryAmounts(c.var.db, { start: `${q.data.to}-01`, months: 1 }, q.data.to),
    all(c.var.db, itemCategoryNames()),
    // へそくりの累計の線(表 I)。期間の月のうち数え始めから今月までの点(累計は期間の前の分も含む)
    readSavingsMonths(c.var.db, jstDate().slice(0, 7)),
  ])
  const savings = saved.filter((m) => m.month >= q.data.from && m.month <= q.data.to)
  return c.json({ from: q.data.from, to: q.data.to, points: results, lastMonth, itemCategories: names, savings, savingsTotal: savingsOf(saved).total })
})
