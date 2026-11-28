// 画面が集計の応答から作る規則。正本: docs/設計/データと照合.md 表 G(グラフ)・表 H(ホームの行)・§6 の J9・J10
// 商品カテゴリの色は基盤 §2.2(予算のある変動費の商品カテゴリに並び順で --c1〜--c6、「ほか」は --c7)
// 種類による分け方は表 M の印(shared/kinds.ts)で決める
import { kindRule } from '../../shared/kinds'
import { must } from '../../shared/must'

export type ItemCategoryAmount = {
  itemCategoryId: number
  name: string
  kind: string // 種類の code。扱いは表 M(kindRule)
  amount: number
  budget: number | null
}

const BUDGET_COLORS = ['--c1', '--c2', '--c3', '--c4', '--c5', '--c6']
export const OTHER_COLOR = '--c7'

/** 予算のある変動費の商品カテゴリ(G1・H3)に、並び順で色を振る(7 個目からは初めに戻る) */
function budgetColors(cats: ItemCategoryAmount[]) {
  const colors = new Map<number, string>()
  cats
    .filter((c) => kindRule(c.kind).monthly && c.budget !== null)
    .forEach((c, i) => colors.set(c.itemCategoryId, must(BUDGET_COLORS[i % BUDGET_COLORS.length], '剰余は色の数より小さい')))
  return colors
}

export type HomeRows = {
  /** H3: 自分の行(使った額 / 予算・ゲージ) */
  budgetRows: (ItemCategoryAmount & { budget: number; color: string })[]
  /** H4: 「ほか」の 1 行(H4 が 1 つ以上あるときだけ) */
  other: { amount: number; items: { name: string; amount: number }[] } | null
  /** H1: 「固定費」の 1 行(固定費の商品カテゴリが 1 つ以上あれば額が 0 でも出す = J9) */
  fixed: { amount: number; names: string[] } | null
  /** ホームの合計 = H3 と H4 の額の和(変動費) */
  variableTotal: number
  /** H3 の予算の和(「予算 ¥… · 残り ¥…」の元。残り = 予算の和 − ホームの合計) */
  budgetTotal: number
}

/** 表 H。応答の並び(商品カテゴリの決まった順)を保つ */
export function homeRows(cats: ItemCategoryAmount[]): HomeRows {
  const colors = budgetColors(cats)
  const budgetRows: HomeRows['budgetRows'] = []
  const otherItems: { name: string; amount: number }[] = []
  const fixed: ItemCategoryAmount[] = []
  for (const c of cats) {
    const rule = kindRule(c.kind)
    if (rule.fixedLine) fixed.push(c) // H1
    else if (rule.monthly && c.budget !== null) budgetRows.push({ ...c, budget: c.budget, color: must(colors.get(c.itemCategoryId), '予算のある商品カテゴリに色を振った') }) // H3
    else if (rule.monthly && c.amount !== 0) otherItems.push({ name: c.name, amount: c.amount }) // H4
    // H2(固定費の 1 行でも変動費でもない種類)・H5(予算なしで 0)は出さない
  }
  const otherAmount = otherItems.reduce((a, x) => a + x.amount, 0)
  return {
    budgetRows,
    other: otherItems.length > 0 ? { amount: otherAmount, items: otherItems } : null,
    fixed: fixed.length > 0 ? { amount: fixed.reduce((a, c) => a + c.amount, 0), names: fixed.map((c) => c.name) } : null,
    variableTotal: budgetRows.reduce((a, c) => a + c.amount, 0) + otherAmount,
    budgetTotal: budgetRows.reduce((a, c) => a + c.budget, 0),
  }
}

export type Slice = { key: string; name: string; value: number; color: string }

/** 表 G の円グラフ(その月)。商品カテゴリの決まった順・「ほか」は最後。負の額は 0 として描く(J10) */
export function pieSlices(cats: ItemCategoryAmount[]): Slice[] {
  const colors = budgetColors(cats)
  const slices: Slice[] = []
  let other = 0
  for (const c of cats) {
    if (!kindRule(c.kind).monthly) continue // G3・G4
    if (c.budget !== null) slices.push({ key: `c${c.itemCategoryId}`, name: c.name, value: Math.max(c.amount, 0), color: must(colors.get(c.itemCategoryId), '予算のある商品カテゴリに色を振った') }) // G1
    else other += c.amount // G2
  }
  slices.push({ key: 'other', name: 'ほか', value: Math.max(other, 0), color: OTHER_COLOR })
  return slices
}

export type TrendPoint = { month: string; itemCategoryId: number; kind: string; amount: number }
export type Trend = {
  months: string[]
  /** 積む帯(G1 の商品カテゴリごと + G2 の「ほか」)。values は月ごと。描く値なので負は 0(J10) */
  bands: { key: string; name: string; color: string; values: number[] }[]
  /** 縦軸の最大 = 積んだ額の最大 */
  maxStack: number
}

/**
 * 表 G の推移。G1 と G2 を分ける予算は、期間の最後の月に効く予算(lastMonth = その月の §4.2 の応答)で全部の月に当てる(J10)
 */
export function trend(months: string[], points: TrendPoint[], lastMonth: ItemCategoryAmount[]): Trend {
  const colors = budgetColors(lastMonth)
  const budgeted = lastMonth.filter((c) => kindRule(c.kind).monthly && c.budget !== null)
  const budgetedIds = new Set(budgeted.map((c) => c.itemCategoryId))
  const index = new Map(months.map((m, i) => [m, i]))
  const own = new Map(budgeted.map((c) => [c.itemCategoryId, months.map(() => 0)]))
  const other = months.map(() => 0)
  for (const p of points) {
    const i = index.get(p.month)
    if (i === undefined) continue
    if (!kindRule(p.kind).monthly) continue // G3・G4 はグラフに出さない
    // G1(予算のある商品カテゴリの帯)・G2(ほか)
    const row = budgetedIds.has(p.itemCategoryId) ? must(own.get(p.itemCategoryId), '予算のある商品カテゴリごとに作った') : other
    row[i] = must(row[i], '月の数だけ 0 で作った') + p.amount
  }
  const clamp = (v: number[]) => v.map((x) => Math.max(x, 0))
  const bands = [
    ...budgeted.map((c) => ({ key: `c${c.itemCategoryId}`, name: c.name, color: must(colors.get(c.itemCategoryId), '予算のある商品カテゴリに色を振った'), values: clamp(must(own.get(c.itemCategoryId), '予算のある商品カテゴリごとに作った')) })),
    { key: 'other', name: 'ほか', color: OTHER_COLOR, values: clamp(other) },
  ]
  const maxStack = Math.max(0, ...months.map((_, i) => bands.reduce((a, b) => a + must(b.values[i], '帯は月の数だけ値を持つ'), 0)))
  return { months, bands, maxStack }
}
