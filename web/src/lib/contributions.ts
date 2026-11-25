// 振込の画面の計算(DOM を使わない)。正本: データと照合 表 TR
import type { Res } from '../../shared/contracts'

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
