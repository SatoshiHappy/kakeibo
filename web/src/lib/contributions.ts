// 振込の画面の計算(DOM を使わない)。正本: データと照合 表 TR
import type { Res } from '../../shared/contracts'
import { shiftMonth } from './format'

export type Member = Res<'GET /api/contributions'>['members'][number]
type Next = NonNullable<Member['next']>

/** 表 TR の 2〜4 行: 出す額・次の月へ繰り越す額(立て替えが多いとき)・「振り込んだ」の初めの値 */
export function nextView(next: Pick<Next, 'amount'>): { shown: number; carry: number | null; initialPaid: number } {
  if (next.amount < 0) return { shown: 0, carry: -next.amount, initialPaid: 0 } // 4
  return { shown: next.amount, carry: null, initialPaid: next.amount } // 2・3
}

/** 'YYYY-MM' → 「12 月分」の月の数 */
export const monthNumber = (month: string) => Number(month.slice(5, 7))

/**
 * 負担額の画面の「いつから」の選択肢(古い月の順。§4.16): 今月の 12 か月前から 12 か月先まで。
 * 履歴にそれより前の月があればその月から(今の行を同じ月で直せるように)
 */
export function monthChoices(thisMonth: string, amounts: Pick<Member['amounts'][number], 'fromMonth'>[]): string[] {
  const oldest = amounts.reduce((o, a) => (a.fromMonth < o ? a.fromMonth : o), shiftMonth(thisMonth, -12))
  const last = shiftMonth(thisMonth, 12)
  const out: string[] = []
  for (let m = oldest; m <= last; m = shiftMonth(m, 1)) out.push(m)
  return out
}

/** 負担額の履歴(新しい月の順)に、fromMonth から効く行を書いた後の形(同じ月の行は置き換える。押した時点で画面に出す) */
export function withAmount(amounts: Member['amounts'], fromMonth: string, amount: number | null): Member['amounts'] {
  return [...amounts.filter((a) => a.fromMonth !== fromMonth), { fromMonth, amount }].sort((a, b) => (a.fromMonth < b.fromMonth ? 1 : -1))
}

/** 負担額の画面の履歴の行の印(§4.16): 今月に効く行 = 今、それより後の月の行 = 予定、前の行 = 前 */
export function amountRows(amounts: Member['amounts'], thisMonth: string): (Member['amounts'][number] & { when: 'future' | 'current' | 'past' })[] {
  const current = amounts.reduce<string | null>((c, a) => (a.fromMonth <= thisMonth && (c === null || a.fromMonth > c) ? a.fromMonth : c), null)
  return amounts.map((a) => ({ ...a, when: a.fromMonth > thisMonth ? 'future' : a.fromMonth === current ? 'current' : 'past' }))
}
