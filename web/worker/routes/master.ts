// 商品カテゴリ・予算・決済方法・集計の口。正本: docs/仕様/要求.md の集計・docs/設計/データと照合.md §1.3・§1.4・§4
import { Hono } from 'hono'
import { kindRule } from '../../shared/kinds'
import { jstDate, nowIso } from '../../shared/dates'
import { budgetBody, itemCategoryOrderBody, createItemCategoryBody, month, totalsQuery, trendQuery, updateItemCategoryBody } from '../../shared/contracts/inputs'
import type { AppEnv } from '../types'
import { savings as savingsOf } from '../domain/savings'
import { readSavingsMonths } from '../services/savings'
import { clearBudgetOnChange, upsertBudget } from '../db/budgets'
import { itemCategoryIds, itemCategoryNames, itemCategoryState, insertItemCategory, isDuplicateItemCategoryName, isSystemCategoryRetire, isUsedByRecurring, setSortOrder, updateItemCategory } from '../db/item_categories'
import { kindExists } from '../db/item_category_kinds'
import { firstOccurredOn } from '../db/entries'
import { methodLabels } from '../db/payment_methods'
import { paidFromChoices, paidFromReads } from '../services/paidFrom'
import { itemCategoriesWithRole } from '../db/reads/expenses'
import { itemCategoryPrefs, trendPoints } from '../db/reads/master'
import { ok, transact, transactOk } from '../db/run'
import { itemCategoryAmounts } from '../services/itemCategories'
import { must } from '../../shared/must'

export const master = new Hono<AppEnv>()

// 外の AI の道具の一覧: 支払元の選択肢(表 PF)と、過去の支出が持つ決済方法の名前
master.get('/payment-methods', async (c) => {
  const [paymentMethods, selectable, walletRows] = transactOk(c.var.db, (t) => t.run(methodLabels(), ...paidFromReads()))
  return c.json({ paymentMethods, paidFrom: paidFromChoices(selectable, walletRows, c.get('user').id).paidFrom })
})

master.get('/item-categories', async (c) => {
  const results = transactOk(c.var.db, (t) => t.all(itemCategoriesWithRole()))
  return c.json({ itemCategories: results.map((r) => ({ ...r, retired: r.retired === 1 })) })
})

master.post('/item-categories', async (c) => {
  const parsed = createItemCategoryBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  const r = transact(c.var.db, (t) => {
    // 種類の値は参照の表 category_kinds が正本(§1.3)。書く前に確かめ、無い・選べない(表 M の selectable でない)なら 400(結果の優先順は §1.3)
    if (!kindRule(b.kind).selectable || !t.first(kindExists(b.kind))) return t.refuse('invalid_kind')
    try {
      const [res] = t.run(insertItemCategory(b.name, b.kind, b.carriesOver ?? false))
      return ok(res.lastRowId)
    } catch (e) {
      // 名前の重なりの正本は UNIQUE(受けたらすぐ断りを返す = 基盤 §9.2 の R2 の読みに替えるまでの形)
      if (isDuplicateItemCategoryName(e)) return t.refuse('duplicate_name')
      throw e
    }
  })
  if (!r.ok) return r.error === 'invalid_kind' ? c.json({ error: r.error }, 400) : c.json({ error: r.error }, 409)
  return c.json({ id: r.value }, 201)
})

// 商品カテゴリの並びを入れ直す(§4.11)。ids = すべての商品カテゴリ(やめた商品カテゴリを含む)を新しい並びで 1 回ずつ。1 つの tx で書く。
// 結果の優先順: 体の形・同じ id の重なり 400 → 今の商品カテゴリの組と違う 409 order_mismatch(画面の一覧が古い)
master.put('/item-categories/order', async (c) => {
  const parsed = itemCategoryOrderBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const ids = parsed.data.ids
  const r = transact(c.var.db, (t) => {
    const now = new Set(t.all(itemCategoryIds()).map((row) => row.id))
    if (now.size !== ids.length || ids.some((id) => !now.has(id))) return t.refuse('order_mismatch')
    t.run(...ids.map((id, i) => setSortOrder(id, i + 1)))
    return ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, 409)
  return c.json({ ids })
})

// 名前・並び・種類を変える・やめる/戻す(§1.3)。規則が指す商品カテゴリはやめられない(トリガー。BEFORE UPDATE なので名前の UNIQUE より先に当たる)。
// 断りの優先順はトリガーと UNIQUE の評価の順にあるので、読みに替えずに受けて断る(決定のレビューの I9)
master.patch('/item-categories/:id{[0-9]+}', async (c) => {
  const parsed = updateItemCategoryBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const b = parsed.data
  const thisMonth = jstDate().slice(0, 7)
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    if (b.kind !== undefined && (!kindRule(b.kind).selectable || !t.first(kindExists(b.kind)))) return t.refuse('invalid_kind')
    // やめる・種類を変える = その月(日本時間)から予算なし(§1.4 の「この月から予算なし」の行を書き、先の月に入れた予算の行を消す)。前の月は当時の予算のまま。戻しても予算は戻らない
    // (種類を変えたときも書くのは、予算は変動費の商品カテゴリだけが持ち、固定費・特別費から戻したときに前の予算が出てこないように。§4.11)。
    // 書くかは書く時の状態で決めるので、書き換える文の前に置く
    try {
      const results = t.run(...clearBudgetOnChange(id, thisMonth, { retire: b.retired === true, kind: b.kind ?? null }), updateItemCategory(id, b, now))
      // 最後の文 = 商品カテゴリの書き換え(予算の文の数によらない)
      return must(results.at(-1), 'tx は文の数だけ結果を返す').changes === 0 ? t.refuse('not_found') : ok(id)
    } catch (e) {
      if (isDuplicateItemCategoryName(e)) return t.refuse('duplicate_name')
      if (isSystemCategoryRetire(e)) return t.refuse('system_category')
      if (isUsedByRecurring(e)) return t.refuse('used_by_recurring')
      throw e
    }
  })
  if (!r.ok) return c.json({ error: r.error }, PATCH_STATUS[r.error])
  return c.json({ id: r.value })
})
const PATCH_STATUS = { invalid_kind: 400, not_found: 404, duplicate_name: 409, system_category: 409, used_by_recurring: 409 } as const

// 商品カテゴリと予算の画面(データと照合 §4.11): やめた商品カテゴリも返し、その月に効く予算を添える
master.get('/prefs', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const results = transactOk(c.var.db, (t) => t.all(itemCategoryPrefs(m.data)))
  return c.json({
    month: m.data,
    itemCategories: results.map((r) => ({ ...r, retired: r.retired === 1, carriesOver: r.carriesOver === 1 })),
  })
})

// 予算: ある月から効く額を入れる。null は「この月から予算なし」(§1.4)
master.put('/budgets', async (c) => {
  const parsed = budgetBody.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const b = parsed.data
  // 予算は変動費の種類(表 M の monthly)だけ(固定費・特別費は比べない。§4.11・2026-11-17 ユーザー回答)・やめた商品カテゴリは持たない(やめた月から予算なし = §1.4)。
  // 表 VR の VR25〜VR28。結果の優先順: 体 → 商品カテゴリが無い → やめた → 種類(読みと書きは同じ tx なので、書く時の照らし = VR27 は起きない)
  const r = transact(c.var.db, (t) => {
    const cat = t.first(itemCategoryState(b.itemCategoryId))
    if (!cat) return t.refuse('invalid_item_category')
    if (cat.retired_at !== null) return t.refuse('retired_item_category') // VR25
    if (!kindRule(cat.kind).monthly) return t.refuse('budget_not_variable') // VR26
    t.run(upsertBudget(b.itemCategoryId, b.fromMonth, b.amount)) // VR28
    return ok(null)
  })
  if (!r.ok) return r.error === 'invalid_item_category' ? c.json({ error: r.error }, 400) : c.json({ error: r.error }, 409)
  return c.json({ ok: true })
})

// 月の商品カテゴリ別の合計と予算(円グラフ・予算との比較。§4.2)
master.get('/summary', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  return c.json({ month: m.data, itemCategories: transactOk(c.var.db, (t) => itemCategoryAmounts(t, { start: `${m.data}-01`, months: 1 }, m.data)) })
})

// 商品カテゴリごとの総計(§4.4): year を渡せばその年、渡さなければ通算
master.get('/summary/totals', async (c) => {
  const q = totalsQuery.safeParse({ year: c.req.query('year') })
  if (!q.success) return c.json({ error: 'invalid_year' }, 400)
  const year = q.data.year
  const range = year === undefined ? null : ({ start: `${year}-01-01`, months: 12 } as const)
  // firstYear: 記録のいちばん古い年(画面が去年より前の年を選べるように。記録が無ければ null)
  const [itemCategories, oldest] = transactOk(c.var.db, (t) => [itemCategoryAmounts(t, range, null), t.first(firstOccurredOn())] as const)
  return c.json({ year: year === undefined ? null : Number(year), firstYear: oldest?.d ? Number(oldest.d.slice(0, 4)) : null, itemCategories })
})

// 月ごとの商品カテゴリ別の合計(積み上げ折れ線。月をまたいで累計しない。§4.1)。種類で分けるのは画面(表 G)
master.get('/summary/trend', async (c) => {
  const q = trendQuery.safeParse({ from: c.req.query('from'), to: c.req.query('to') })
  if (!q.success || q.data.from > q.data.to) return c.json({ error: 'invalid_range' }, 400)
  const thisMonth = jstDate().slice(0, 7)
  const { from, to } = q.data
  const [results, lastMonth, names, saved] = transactOk(c.var.db, (t) => [
    t.all(trendPoints(from, to)),
    // 推移の画面を 1 回で出す(データと照合 §4.1): 最後の月の §4.2(表 G の予算)と商品カテゴリの名前
    itemCategoryAmounts(t, { start: `${to}-01`, months: 1 }, to),
    t.all(itemCategoryNames()),
    // へそくりの累計の線(表 I)。期間の月のうち数え始めから今月までの点(累計は期間の前の分も含む)
    readSavingsMonths(t, thisMonth),
  ] as const)
  const savings = saved.filter((m) => m.month >= q.data.from && m.month <= q.data.to)
  return c.json({ from: q.data.from, to: q.data.to, points: results, lastMonth, itemCategories: names, savings, savingsTotal: savingsOf(saved).total })
})
