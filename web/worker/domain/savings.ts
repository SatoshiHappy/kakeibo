// 浮いた額の積み上げ。正本: docs/設計/データと照合.md §4.13・表 P・表 Z
// 月の浮いた額 = 毎月変わる費目の予算の計 − 毎月変わる支出(ホームの「残り」と同じ。表 H)
// 累計 = 終わった月の浮いた額の和 − 貯蓄から引く種類の支出の和(表 Z)
import type { SavingsMonth } from '../../shared/savings'
import { addMonths } from '../time'

export type { SavingsMonth }

export type BudgetRow = { categoryId: number; fromMonth: string; amount: number | null }

export type Savings = {
  /** 表 P で累計に足す月(P1)の浮いた額の和から、表 Z で引く支出を引いた額。負を含む */
  total: number
  /** 足した月の数 */
  months: number
  /** 今月の浮いた額の見込み(P3)。今月の予算の計が 0 なら null(P4) */
  current: number | null
}

/** 予算を入れた最初の月 = 額が NULL でない行のいちばん古い from_month。無ければ null */
export function firstMonth(budgets: BudgetRow[]): string | null {
  return budgets.reduce<string | null>((a, b) => (b.amount !== null && (a === null || b.fromMonth < a) ? b.fromMonth : a), null)
}

/**
 * 月ごとの浮いた額。数え始め = 予算を入れた最初の月と、貯蓄から使った最初の月の早い方。今月で止める(P5・Z3)。
 * budgets = 毎月変わる費目の予算の行、spent = 月ごとの毎月変わる支出、withdrawn = 月ごとの貯蓄から引く支出、thisMonth = 日本時間の今月
 */
export function savingsMonths(budgets: BudgetRow[], spent: Map<string, number>, withdrawn: Map<string, number>, thisMonth: string): SavingsMonth[] {
  const starts = [firstMonth(budgets), ...withdrawn.keys()].filter((m): m is string => m !== null).sort()
  if (starts.length === 0) return []
  const rows = [...budgets].sort((a, b) => (a.fromMonth < b.fromMonth ? -1 : a.fromMonth > b.fromMonth ? 1 : 0))
  // ある月の予算 = その費目の from_month <= M のうち最も新しい行(§1.4)。月を進めながら、行が効くたびに計を差し替える
  const effective = new Map<number, number>()
  let budget = 0
  let next = 0
  let closed = 0 // 終わった月の累計(P1 の和 − 引いた額)
  const out: SavingsMonth[] = []
  for (let m = starts[0]!; m <= thisMonth; m = addMonths(m, 1)) {
    for (; next < rows.length && rows[next]!.fromMonth <= m; next++) {
      const r = rows[next]!
      budget += (r.amount ?? 0) - (effective.get(r.categoryId) ?? 0)
      effective.set(r.categoryId, r.amount ?? 0)
    }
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

/** ホームの浮いた額(§4.13)。累計は月ごとの点の累計から作る(今月の点の累計 − 今月の見込み = 終わった月の和 − 引いた額の和) */
export function savings(months: SavingsMonth[]): Savings {
  const cur = months.at(-1) // 点は今月で終わる
  if (!cur) return { total: 0, months: 0, current: null }
  return {
    total: cur.cumulative - (cur.estimated ? (cur.saved ?? 0) : 0),
    months: months.filter((m) => !m.estimated && m.saved !== null).length,
    current: cur.estimated ? cur.saved : null,
  }
}
