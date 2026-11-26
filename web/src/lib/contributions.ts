// 振込の画面の計算(DOM を使わない)。正本: データと照合 表 TR
import type { Res } from '../../shared/contracts'
import { yen } from './format'

export type Member = Res<'GET /api/contributions'>['members'][number]
type Next = NonNullable<Member['next']>

/** 表 TR の 2〜4 行: 出す額・次の月へ繰り越す額(立て替えが多いとき)・「振り込んだ」の初めの値 */
export function nextView(next: Pick<Next, 'amount'>): { shown: number; carry: number | null; initialPaid: number } {
  if (next.amount < 0) return { shown: 0, carry: -next.amount, initialPaid: 0 } // 4
  return { shown: next.amount, carry: null, initialPaid: next.amount } // 2・3
}

/** 'YYYY-MM' → 「12 月分」の月の数 */
export const monthNumber = (month: string) => Number(month.slice(5, 7))

/** 負担額の履歴(新しい月の順)に、fromMonth から効く行を書いた後の形(同じ月の行は置き換える。押した時点で画面に出す) */
export function withAmount(amounts: Member['amounts'], fromMonth: string, amount: number | null): Member['amounts'] {
  return [...amounts.filter((a) => a.fromMonth !== fromMonth), { fromMonth, amount }].sort((a, b) => (a.fromMonth < b.fromMonth ? 1 : -1))
}


/**
 * 負担額の画面の各行の「どの月から続いている額か」(§4.16)。row = その月に効く行(shared/contributions の effectiveAmountRow)。
 * none = まだ入れていない・this = この月に入れた額・from = 前の月(fromMonth)から続く額
 */
export function amountSource(row: { fromMonth: string } | null, month: string): { kind: 'none' } | { kind: 'this' } | { kind: 'from'; fromMonth: string } {
  if (row === null) return { kind: 'none' }
  return row.fromMonth === month ? { kind: 'this' } : { kind: 'from', fromMonth: row.fromMonth }
}

type PaymentRecord = Member['payments'][number]

/** 開いたときの月(表 TM の下の注): 人の次の月のうち最も前の月。全員の次の月が無ければ今月 */
export function homeMonth(members: Pick<Member, 'next'>[], thisMonth: string): string {
  const months = members.flatMap((m) => (m.next ? [m.next.month] : []))
  return months.length === 0 ? thisMonth : months.reduce((a, b) => (b < a ? b : a))
}

/** › で進める最後の月(表 TM の下の注): 今月・人の次の月・記録の月の最も後 */
export function latestMonth(members: Pick<Member, 'next' | 'payments'>[], thisMonth: string): string {
  let last = thisMonth
  for (const m of members) for (const month of [m.next?.month, ...m.payments.map((p) => p.month)]) if (month !== undefined && month > last) last = month
  return last
}

/** 繰り越しの行の名前(表 TM の下の注)。0 なら行を出さない(null)。prevMonth = 前の記録の月 */
export function carriedLabel(carried: number, prevMonth: string | null): string | null {
  if (carried === 0 || prevMonth === null) return null
  return `${monthNumber(prevMonth)}月分の${carried > 0 ? '不足' : '多い分'}`
}

export type MonthCard =
  | { kind: 'recorded'; record: PaymentRecord; prevMonth: string | null; latest: boolean; diff: number; shownExpected: number } // TM1
  | { kind: 'noContribution' } // TM2
  | { kind: 'due'; next: NonNullable<Member['next']>; prevMonth: string | null } // TM3
  | { kind: 'none' } // TM4
  | { kind: 'earlier'; month: string } // TM5

/** 表 TM: 見る月 month の人の行。payments は新しい月の順(API の順) */
export function monthCard(m: Pick<Member, 'next' | 'payments'>, month: string): MonthCard {
  const i = m.payments.findIndex((p) => p.month === month)
  if (i >= 0) {
    const record = m.payments[i]!
    // 差 = 振り込む額 − 振り込んだ額(正 = 少なく振り込んだ)
    return { kind: 'recorded', record, prevMonth: m.payments[i + 1]?.month ?? null, latest: i === 0, diff: record.expected - record.paid, shownExpected: Math.max(record.expected, 0) }
  }
  if (m.next === null) return { kind: 'noContribution' }
  if (m.next.month === month) return { kind: 'due', next: m.next, prevMonth: m.payments[0]?.month ?? null }
  return m.next.month > month ? { kind: 'none' } : { kind: 'earlier', month: m.next.month }
}

/** 表 TM の TM1 の差の行(diff = 振り込む額 − 振り込んだ額)。0 なら出さない(null) */
export function diffText(diff: number): string | null {
  if (diff === 0) return null
  return diff > 0 ? `${yen(diff)} 少なく振り込んだ → 次の振込に足す` : `${yen(-diff)} を次の振込から引く`
}
