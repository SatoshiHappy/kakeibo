// 合計の画面の期間(月の範囲。両端の月を含む。2026-12-03 利用者「デフォルトが1ヶ月で年月単位での指定ができるようにしてほしい」)
import { addMonths } from '../../shared/dates'

export type MonthRange = { from: string; to: string }

/** 選べる月(新しい順): 記録のいちばん古い月(無ければ今月)から今月まで */
export function monthChoices(firstMonth: string | null, thisMonth: string): string[] {
  const oldest = firstMonth !== null && firstMonth < thisMonth ? firstMonth : thisMonth
  const out: string[] = []
  for (let m = thisMonth; m >= oldest; m = addMonths(m, -1)) out.push(m)
  return out
}

/** 始めか終わりの月を選び直す。始めが終わりより後になったら、もう一方を選んだ月に揃える(範囲が逆にならない) */
export function pickMonth(range: MonthRange, side: keyof MonthRange, month: string): MonthRange {
  if (side === 'from') return { from: month, to: month > range.to ? month : range.to }
  return { from: month < range.from ? month : range.from, to: month }
}
