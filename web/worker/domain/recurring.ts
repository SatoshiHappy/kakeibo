// 毎月決まった支出の日付の規則(その月に無い日は月末・次の月・登録した日以後の最初の日)。正本: docs/設計/データと照合.md §1.17・表 Q
import { addMonths } from '../../shared/dates'

/** 月 `YYYY-MM` の day 日。その月に無い日は月末 */
export function dateIn(month: string, day: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`
}

/** 次の月の day 日(作った後に next_on を進める先) */
export function nextAfter(date: string, day: number): string {
  return dateIn(addMonths(date.slice(0, 7), 1), day)
}

/** 登録した日(today)以後で最初の day 日(next_on の初めの値) */
export function firstOn(today: string, day: number): string {
  const here = dateIn(today.slice(0, 7), day)
  return here >= today ? here : nextAfter(today, day)
}
