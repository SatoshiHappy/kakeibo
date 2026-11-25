// 次に振り込む額(表 TR)。計算だけ(D1 を読まない)。口が読んだ行を渡す
import { addMonths } from '../time'

/** advancesTotal = 記録したときのその人の立て替えの和 */
export type Payment = { month: string; due: number; paid: number; advancesTotal: number; createdAt: string }
/** updatedAt = 立て替えを入れた・直した時刻(支出の版) */
export type Advance = { expenseId: number; occurredOn: string; storeName: string; amount: number; updatedAt: string }
/** 負担額の履歴の 1 行(fromMonth から効く。amount = null は「この月から対象でない」) */
export type ContributionAmount = { fromMonth: string; amount: number | null }

/** 月 month に効く負担額 = fromMonth が month 以前で最も新しい行の額(行が無ければ null。データと照合 §1.20) */
export function contributionAt(amounts: ContributionAmount[], month: string): number | null {
  let hit: ContributionAmount | null = null
  for (const a of amounts) if (a.fromMonth <= month && (hit === null || a.fromMonth > hit.fromMonth)) hit = a
  return hit?.amount ?? null
}

/**
 * 次の月(表 TR)= 起点の月以後で、効く負担額が NULL でない最初の月。起点 = 最後の記録の次の月(記録が無ければ履歴の最初の月)。
 * そういう月が無ければ null(TR1)。負担額が「なし」の期間の月は記録の対象でないので飛ばす
 */
export function nextMonth(payments: Payment[], amounts: ContributionAmount[]): string | null {
  const last = latest(payments)
  const start = last === null ? null : addMonths(last.month, 1)
  if (start !== null && contributionAt(amounts, start) !== null) return start
  // 起点に効く額が無い・なし → 起点より後(記録が無ければ全部)の、額のある行の最も古い月
  let found: string | null = null
  for (const a of amounts) if (a.amount !== null && (start === null || a.fromMonth > start) && (found === null || a.fromMonth < found)) found = a.fromMonth
  return found
}

const latest = (payments: Payment[]) => payments.reduce<Payment | null>((a, p) => (a === null || p.month > a.month ? p : a), null)

/**
 * 表 TR の 2〜4 行。month = 次の月(nextMonth)、contribution = その月に効く負担額。payments はその人の記録(順は問わない)、advances はその人の今の立て替えの全部。
 * 次に振り込む額 = 負担額 + 記録の差の和(due − paid) − 立て替えの和 = 負担額 + carried − advanceChange
 */
export function nextContribution(month: string, contribution: number, payments: Payment[], advances: Advance[]) {
  const last = latest(payments)
  const recordDiff = payments.reduce((s, p) => s + p.due - p.paid, 0)
  const advanceTotal = advances.reduce((s, a) => s + a.amount, 0)
  const atLast = last?.advancesTotal ?? 0
  return {
    month,
    amount: contribution + recordDiff - advanceTotal,
    // 前の振込から繰り越す額(正 = 足りなかった分、負 = 多く振り込んだ・引ききれなかった立て替え)
    carried: recordDiff - atLast,
    // 前の振込の後に増えた(負なら減った)立て替え
    advanceChange: advanceTotal - atLast,
    // 前の振込の後に入れた・直した立て替え(確かめる一覧。同じ秒は後に数える。和は advanceChange と合うとは限らない)
    advances: (last === null ? advances : advances.filter((a) => a.updatedAt >= last.createdAt)).map((a) => ({
      expenseId: a.expenseId,
      occurredOn: a.occurredOn,
      storeName: a.storeName,
      amount: a.amount,
    })),
  }
}
