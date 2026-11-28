// へそくりの積み上げ。正本: docs/設計/データと照合.md §4.13・表 P・表 Z
// 月のへそくり = 変動費の商品カテゴリの予算の計 − 変動費(ホームの「残り」と同じ。表 H)
// 累計 = 終わった月のへそくりの和 − へそくりから引く種類の支出の和(表 Z)
import type { SavingsMonth } from '../../shared/savings'
import { addMonths } from '../../shared/dates'

export type { SavingsMonth }

export type Savings = {
  /** 表 P で累計に足す月(P1)のへそくりの和から、表 Z で引く支出を引いた額。負を含む */
  total: number
  /** 足した月の数 */
  months: number
  /** 今月のへそくりの見込み(P3)。今月の予算の計が 0 なら null(P4) */
  current: number | null
}

/**
 * 月ごとのへそくり。数え始め = 予算を入れた最初の月(firstBudget)と、へそくりから使った最初の月の早い方。今月で止める(P5・Z3)。
 * budgets = 月 → 変動費の商品カテゴリの効く予算の計(SQL の BUDGET_SQL と同じ部品で口が読む。無い月は 0)、
 * spent = 月ごとの変動費、withdrawn = 月ごとのへそくりから引く支出、thisMonth = 日本時間の今月
 */
export function savingsMonths(firstBudget: string | null, budgets: Map<string, number>, spent: Map<string, number>, withdrawn: Map<string, number>, thisMonth: string): SavingsMonth[] {
  const starts = [firstBudget, ...withdrawn.keys()].filter((m): m is string => m !== null).sort()
  const start = starts[0]
  if (start === undefined) return []
  let closed = 0 // 終わった月の累計(P1 の和 − 引いた額)
  const out: SavingsMonth[] = []
  for (let m = start; m <= thisMonth; m = addMonths(m, 1)) {
    const budget = budgets.get(m) ?? 0
    const s = spent.get(m) ?? 0
    const saved = budget > 0 ? budget - s : null // P2・P4: 予算の計が 0 の月は数えない
    const w = withdrawn.get(m) ?? 0 // Z1・Z2: 使った月に引く(今月も待たない)
    const estimated = m === thisMonth
    closed -= w
    if (!estimated) closed += saved ?? 0 // P1
    out.push({ month: m, budget, spent: s, saved, withdrawn: w, cumulative: closed + (estimated ? (saved ?? 0) : 0), estimated }) // P3
  }
  return out
}

/** ホームのへそくり(§4.13)。累計は月ごとの点の累計から作る(今月の点の累計 − 今月の見込み = 終わった月の和 − 引いた額の和) */
export function savings(months: SavingsMonth[]): Savings {
  const cur = months.at(-1) // 点は今月で終わる
  if (!cur) return { total: 0, months: 0, current: null }
  return {
    total: cur.cumulative - (cur.estimated ? (cur.saved ?? 0) : 0),
    months: months.filter((m) => !m.estimated && m.saved !== null).length,
    current: cur.estimated ? cur.saved : null,
  }
}
