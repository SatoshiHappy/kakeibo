// 浮いた額の積み上げ。正本: docs/設計/データと照合.md §4.13・表 P
// 月の浮いた額 = 毎月変わる費目の予算の計 − 毎月変わる支出(ホームの「残り」と同じ。表 H)
// 累計 = 終わった月の浮いた額の和 − 貯蓄から引く種類の支出の和(表 Z)
import { addMonths } from '../time'

export type BudgetRow = { categoryId: number; fromMonth: string; amount: number | null }

export type Savings = {
  /** 表 P で累計に足す月(P1)の浮いた額の和から、表 Z で引く支出を引いた額。負を含む */
  total: number
  /** 足した月の数 */
  months: number
  /** 今月の浮いた額の見込み(P3)。今月の予算の計が 0 なら null(P4) */
  current: number | null
}

/** 予算を入れた最初の月 = 額が NULL でない行のいちばん古い from_month。無ければ null(数える月が無い) */
export function firstMonth(budgets: BudgetRow[]): string | null {
  return budgets.reduce<string | null>((a, b) => (b.amount !== null && (a === null || b.fromMonth < a) ? b.fromMonth : a), null)
}

/**
 * budgets = 毎月変わる費目の予算の行、spent = first から今月までの月ごとの毎月変わる支出、
 * withdrawn = 今月の終わりまでの貯蓄から引く種類の支出の和(表 Z)、thisMonth = 日本時間の今月
 */
export function savings(budgets: BudgetRow[], first: string | null, spent: Map<string, number>, withdrawn: number, thisMonth: string): Savings {
  const result: Savings = { total: -withdrawn, months: 0, current: null } // Z1・Z2: 使った月を問わず累計から引く
  if (first === null) return result
  const rows = [...budgets].sort((a, b) => (a.fromMonth < b.fromMonth ? -1 : a.fromMonth > b.fromMonth ? 1 : 0))
  // ある月の予算 = その費目の from_month <= M のうち最も新しい行(§1.4)。月を進めながら、行が効くたびに計を差し替える
  const effective = new Map<number, number>()
  let budget = 0
  let next = 0
  // P5: 先の月は数えない(今月で止める)
  for (let m = first; m <= thisMonth; m = addMonths(m, 1)) {
    for (; next < rows.length && rows[next]!.fromMonth <= m; next++) {
      const r = rows[next]!
      budget += (r.amount ?? 0) - (effective.get(r.categoryId) ?? 0)
      effective.set(r.categoryId, r.amount ?? 0)
    }
    const saved = budget - (spent.get(m) ?? 0)
    if (m === thisMonth) result.current = budget > 0 ? saved : null // P3・P4
    else if (budget > 0) {
      result.total += saved // P1
      result.months += 1
    } // P2: 予算の計が 0 の月は足さない
  }
  return result
}
