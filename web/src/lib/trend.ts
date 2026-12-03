// 推移の画面の表と内訳(データと照合 §4.1・表 G)。表は負の額のまま出す(§6 の J10)
import { kindRule } from '../../shared/kinds'
import { addMonths } from '../../shared/dates'
import type { SavingsMonth } from '../../shared/savings'
import type { TrendPoint } from './itemCategories'
import { must } from '../../shared/must'

export type NamedItemCategory = { id: number; name: string; kind: string }

/** 今月で終わる n か月 */
export const periodMonths = (to: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(to, i - n + 1))

/** 月ごとの変動費の計・前の月との差・特別費の計 */
export function monthRows(months: string[], points: TrendPoint[]) {
  const sums = months.map((month) => ({
    month,
    variable: points.filter((p) => p.month === month && kindRule(p.kind).monthly).reduce((a, p) => a + p.amount, 0),
    extra: points.filter((p) => p.month === month && kindRule(p.kind).extraColumn).reduce((a, p) => a + p.amount, 0),
  }))
  return sums.map((r, i) => {
    const prev = sums[i - 1]
    return { month: r.month, variable: r.variable, diff: prev === undefined ? null : r.variable - prev.variable, extra: r.extra }
  })
}

/** ある月の変動費の商品カテゴリの内訳(商品カテゴリの並び順。0 の商品カテゴリは出さない) */
export function monthBreakdown(month: string, points: TrendPoint[], itemCategories: NamedItemCategory[]) {
  const amount = new Map(points.filter((p) => p.month === month && kindRule(p.kind).monthly).map((p) => [p.itemCategoryId, p.amount]))
  return itemCategories.flatMap((c) => {
    const a = amount.get(c.id) ?? 0
    return a === 0 ? [] : [{ id: c.id, name: c.name, amount: a }]
  })
}

export type TotalItemCategory = { itemCategoryId: number; name: string; kind: string; amount: number }

/** 商品カテゴリごとの総計を種類でまとめる(並びは表 M の totalsOrder。要求「商品カテゴリごとの総計」・データと照合 §4.4) */
export function totalsByKind(cats: TotalItemCategory[]) {
  // 商品カテゴリがある種類だけを出す(並びは表 M。表 M に無い種類 = M0 は最後。2026-12-03 利用者: やめた種類が ¥0 で残らないように)
  const codes = [...new Set(cats.map((c) => c.kind))]
  const groups = codes.sort((a, b) => kindRule(a).totalsOrder - kindRule(b).totalsOrder).map((kind) => ({ kind, label: kindRule(kind).label }))
  return groups.map((g) => {
    const rows = cats.filter((c) => c.kind === g.kind)
    return { ...g, total: rows.reduce((a, c) => a + c.amount, 0), rows }
  })
}

/** 縦軸の目盛り: 0 と、最大を超える切りのよい額まで 2〜4 本(1・2・5 の並びの刻み。千円〜百万円) */
export function axisTicks(max: number): number[] {
  const steps = [1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000]
  const step = steps.find((s) => max / s <= 3) ?? must(steps.at(-1), '刻みの並びは空でない')
  const n = Math.max(1, Math.ceil(max / step))
  return Array.from({ length: n + 1 }, (_, i) => i * step)
}

/** 目盛りの字: 万の単位で小数 1 桁まで(「5万」「0.5万」。千の単位は使わない = 2026-11-17 ユーザー指示) */
export const manYen = (v: number) => (v === 0 ? '0' : `${Number((v / 10_000).toFixed(1))}万`)

export type { SavingsMonth }

/**
 * 表 I の I1〜I4: 累計の線の点。solid = 終わった月の累計(実線)、est = 今月の見込みと、それにつなぐ前の月の点(点線)。
 * 期間に点が 1 つも無ければ null(枠を出さない = I4)
 */
export function savingsLine(months: string[], savings: SavingsMonth[]) {
  const at = new Map(savings.map((s) => [s.month, s]))
  if (!months.some((m) => at.has(m))) return null // I4
  const estIndex = months.findIndex((m) => at.get(m)?.estimated === true)
  const data = months.map((month, i) => {
    const s = at.get(month) // I3: 無ければ打たない
    return {
      month,
      solid: s && !s.estimated ? s.cumulative : null, // I1
      est: s && (s.estimated || i === estIndex - 1) ? s.cumulative : null, // I2
    }
  })
  const values = savings.filter((s) => months.includes(s.month)).map((s) => s.cumulative)
  // 今月の見込みの点(凡例の「見込み」と白い点)
  const estMonth = months[estIndex]
  const est = estMonth === undefined ? undefined : at.get(estMonth)
  const estimate = est ? { index: estIndex, value: est.cumulative } : null
  return { data, estimate, ticks: signedTicks(Math.min(0, ...values), Math.max(0, ...values)) }
}

/** 縦軸の目盛り: 0 を含み、最小と最大を覆う(刻みは axisTicks と同じ 1・2・5 の並び) */
export function signedTicks(min: number, max: number): number[] {
  const step = must(axisTicks(Math.max(-min, max))[1], 'axisTicks は 0 と 1 本以上の目盛りを返す')
  const lo = Math.floor(min / step)
  const hi = Math.max(lo + 1, Math.ceil(max / step))
  return Array.from({ length: hi - lo + 1 }, (_, i) => (lo + i) * step)
}

/** 表 I の I5〜I9: 内訳のへそくりの行(出さないものは null)。withdrawn はへそくりから使った額(返品が上回れば負) */
export function savingsBreakdown(s: SavingsMonth | undefined) {
  if (!s) return null // I9
  const saved = s.saved !== null ? { budget: s.budget, spent: s.spent, saved: s.saved, estimated: s.estimated } : null // I5・I6
  if (saved === null && s.withdrawn === 0) return null // I8
  return { saved, withdrawn: s.withdrawn === 0 ? null : s.withdrawn } // I6・I7
}

/**
 * 合計の画面のいちばん上の箱: 期間の合計・変動費＋固定費(毎月の暮らしの額 = 表 M の monthly か fixedLine の種類)・種類ごとの小計
 * (2026-12-03 利用者「合計額の箱もあっていいと思った」→「各分類ごとの合計も出してほしい。あとは変動費＋固定費は別で出してほしい」)
 */
export function totalsSummary(cats: TotalItemCategory[]) {
  const groups = totalsByKind(cats)
  return {
    total: cats.reduce((a, c) => a + c.amount, 0),
    living: cats.filter((c) => kindRule(c.kind).monthly || kindRule(c.kind).fixedLine).reduce((a, c) => a + c.amount, 0),
    kinds: groups.map((g) => ({ kind: g.kind, label: g.label, total: g.total })),
  }
}
