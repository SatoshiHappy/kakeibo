// ホームの今月の面(見た目.md §6 の表 TH)。画面が応答から作る規則
import { daysBetween, jstDate } from '../../shared/dates'

type Hero = {
  /** 題(「今月使えるのは」など) */
  title: string
  /** 大きな額の前の言葉(「あと」「超過」「」) */
  lead: string
  amount: number
  over: boolean
  /** 1 日あたり(出さないなら null) */
  perDay: number | null
  /** ゲージの割合(0〜100。出さないなら null) */
  meter: number | null
}

/** 今日を含む月末までの日数(今月を見ているとき) */
export function daysLeftInMonth(today: string): number {
  const [y, m] = today.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  return daysBetween(today, last) + 1
}

/**
 * 表 TH: 予算の有無・残りの符号・今月か で題・額・1 日あたりを決める。
 * monthName = 「11月」(過ぎた月の題)。used = 予算の対象の変動費の合計・budget = 予算の合計
 */
export function heroView(o: { used: number; budget: number; isCurrent: boolean; monthName: string; today?: string }): Hero {
  const today = o.today ?? jstDate()
  if (o.budget <= 0) {
    // TH1・TH2
    return { title: o.isCurrent ? '今月使ったのは' : `${o.monthName}に使ったのは`, lead: '', amount: o.used, over: false, perDay: null, meter: null }
  }
  const rest = o.budget - o.used
  const meter = Math.min(100, Math.max(0, Math.round((o.used / o.budget) * 100)))
  const title = o.isCurrent ? '今月使えるのは' : `${o.monthName}に残ったのは`
  if (rest < 0) return { title, lead: '超過', amount: -rest, over: true, perDay: null, meter } // TH5・TH7
  // TH3(残りがあって今月なら 1 日あたり)・TH4・TH6
  return { title, lead: 'あと', amount: rest, over: false, perDay: o.isCurrent && rest > 0 ? Math.floor(rest / daysLeftInMonth(today)) : null, meter }
}
