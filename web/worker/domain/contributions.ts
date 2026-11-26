// 次に振り込む額(表 TR)。計算だけ(D1 を読まない)。口が読んだ行を渡す
import { contributionAt, type ContributionAmount } from '../../shared/contributions'
import { addMonths } from '../../shared/dates'

/** advancesTotal = 記録したときのその人の立て替えの和 */
export type Payment = { month: string; due: number; paid: number; advancesTotal: number; createdAt: string }
/** updatedAt = 立て替えを入れた・直した時刻(支出の版) */
export type Advance = { expenseId: number; occurredOn: string; storeName: string; amount: number; updatedAt: string }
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

/** 内訳の材料。prev = 前の記録(無ければ null)・diffBefore = 前の記録までの Σ(due − paid)。記録を月の順にたどって作る(walk) */
type Before = { prev: Payment | null; diffBefore: number }

/**
 * 表 TR の内訳(次の振込と、記録の内訳が同じ規則を使う)。advancesTotal = 今(記録なら記録したとき)の立て替えの和・
 * until = 一覧の終わり(記録の created_at。次の振込は null = 今まで)
 */
function breakdown({ due, before, advancesTotal, advances, until }: { due: number; before: Before; advancesTotal: number; advances: Advance[]; until: string | null }) {
  const { prev, diffBefore } = before
  const atPrev = prev?.advancesTotal ?? 0
  // 繰り越し(正 = 足りなかった分、負 = 多く振り込んだ・引ききれなかった立て替え)と、前の記録の後に増えた(負なら減った)立て替え
  const carried = diffBefore - atPrev
  const advanceChange = advancesTotal - atPrev
  return {
    carried,
    advanceChange,
    amount: due + carried - advanceChange,
    // 前の記録の後に入れた・直した立て替え(確かめる一覧。境の同じ秒は後に数える。和は advanceChange と合うとは限らない)
    advances: advances
      .filter((a) => (prev === null || a.updatedAt >= prev.createdAt) && (until === null || a.updatedAt < until))
      .map((a) => ({ expenseId: a.expenseId, occurredOn: a.occurredOn, storeName: a.storeName, amount: a.amount })),
  }
}

/** 記録を月の順にたどり、各記録の内訳と、最後の記録の後の材料(次の振込が使う)を返す */
function walk(payments: Payment[], advances: Advance[]) {
  const ordered = [...payments].sort((a, b) => (a.month < b.month ? -1 : 1))
  let before: Before = { prev: null, diffBefore: 0 }
  const records = []
  for (const p of ordered) {
    const { amount, ...rest } = breakdown({ due: p.due, before, advancesTotal: p.advancesTotal, advances, until: p.createdAt })
    // expected = 記録したときの振り込む額(負もある = 引く額が多かった月)
    records.push({ month: p.month, due: p.due, paid: p.paid, createdAt: p.createdAt, expected: amount, ...rest })
    before = { prev: p, diffBefore: before.diffBefore + p.due - p.paid }
  }
  return { records, after: before }
}

/** 記録の内訳(表 TR の「記録の内訳」)。payments はその人の記録(順は問わない)、advances はその人の今の立て替えの全部。新しい月の順に返す */
export const recordedContributions = (payments: Payment[], advances: Advance[]) => walk(payments, advances).records.reverse()

/**
 * 表 TR の 2〜4 行。month = 次の月(nextMonth)、contribution = その月に効く負担額。payments はその人の記録(順は問わない)、advances はその人の今の立て替えの全部。
 * 次に振り込む額 = 負担額 + 記録の差の和(due − paid) − 立て替えの和 = 負担額 + carried − advanceChange
 */
export function nextContribution(month: string, contribution: number, payments: Payment[], advances: Advance[]) {
  const advancesTotal = advances.reduce((s, a) => s + a.amount, 0)
  const { amount, carried, advanceChange, advances: list } = breakdown({ due: contribution, before: walk(payments, advances).after, advancesTotal, advances, until: null })
  return { month, amount, carried, advanceChange, advances: list }
}
