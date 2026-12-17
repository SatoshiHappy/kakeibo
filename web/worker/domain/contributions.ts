// 次に振り込む額(表 TR)と特別費の上乗せ(表 TX)。計算だけ(DB を読まない)。口が読んだ行を渡す
import { contributionAt, type ContributionAmount } from '../../shared/contributions'
import { addMonths } from '../../shared/dates'

/** advancesTotal = 記録したときのその人の立て替えの和・extrasTotal = 記録したときのその人の上乗せの和(特別費と自費)・personalTotal = その中の自費の和 */
export type Payment = { month: string; due: number; paid: number; advancesTotal: number; extrasTotal: number; personalTotal: number; createdAt: string }
/** updatedAt = 立て替えを入れた・直した時刻(支出の版) */
export type Advance = { expenseId: number; occurredOn: string; storeName: string; amount: number; updatedAt: string }
/** 上乗せ 1 件 = 支出と負担の人の組(amount = その支出の、上乗せする区分の商品のうち、その負担の人の額の和。burdenUserId = 自費の人・特別費は null。updatedAt = 支出の版) */
export type Extra = { expenseId: number; occurredOn: string; storeName: string; burdenUserId: number | null; amount: number; updatedAt: string; createdAt: string }
/** その人の上乗せ 1 件(share = その人の分) */
export type ExtraShare = Extra & { share: number }

/**
 * 表 TX: 特別費 amount を、その月に効く負担額(0 より大きい人だけ)の比で人ごとに分ける。分ける人がいなければ空(上乗せしない = 口座のお金から出たもの)。
 * 円未満は、切り捨てた残りの大きい人から 1 円ずつ配って和を amount に合わせる(同じなら負担額の大きい人、さらに同じなら userId の小さい人)。負の額(返金)も同じ規則
 */
export function splitExtra(amount: number, contributions: { userId: number; contribution: number }[]): Map<number, number> {
  const payers = contributions.filter((c) => c.contribution > 0)
  const total = BigInt(payers.reduce((s, c) => s + c.contribution, 0))
  const result = new Map<number, number>()
  if (total === 0n) return result
  const a = BigInt(amount)
  // floor(a × c / total) と、その残り(BigInt の割り算は 0 へ丸めるので、負の額は 1 つ下げて床にする)
  const parts = payers.map((c) => {
    const num = a * BigInt(c.contribution)
    let base = num / total
    if (num % total !== 0n && num < 0n) base -= 1n
    return { ...c, base, rest: num - base * total }
  })
  let left = a - parts.reduce((s, p) => s + p.base, 0n)
  const order = [...parts].sort((x, y) => (x.rest !== y.rest ? (y.rest > x.rest ? 1 : -1) : y.contribution !== x.contribution ? y.contribution - x.contribution : x.userId - y.userId))
  for (const p of order) {
    if (left <= 0n) break
    p.base += 1n
    left -= 1n
  }
  for (const p of parts) result.set(p.userId, Number(p.base))
  return result
}

/** 自費の上乗せか(負担の人がある = 表 BD の BD4) */
export const isPersonal = (e: Pick<Extra, 'burdenUserId'>) => e.burdenUserId !== null

/** 表 TX を全部の上乗せに掛け、人ごとの上乗せの一覧(分が 0 の件は除く)を返す。amounts = 人ごとの負担額の履歴。負担の人があれば(自費)その人に全額 */
export function extraShares(extras: Extra[], people: { userId: number; amounts: ContributionAmount[] }[]): Map<number, ExtraShare[]> {
  const byUser = new Map<number, ExtraShare[]>(people.map((p) => [p.userId, []]))
  for (const e of extras) {
    const month = e.occurredOn.slice(0, 7)
    // 自費はその人に全額(負担額の比で分けないので、その月の負担額が無くても落とさない = 表 TX の注)。特別費は負担額の比(表 TX)
    const shares: Iterable<[number, number]> =
      e.burdenUserId === null
        ? splitExtra(
            e.amount,
            people.map((p) => ({ userId: p.userId, contribution: contributionAt(p.amounts, month) ?? 0 })),
          )
        : [[e.burdenUserId, e.amount]]
    for (const [userId, share] of shares) {
      if (share === 0) continue
      const list = byUser.get(userId)
      // 同じ支出・同じ種類(特別費か自費か)の上乗せは 1 件にまとめる(額も分も和。一覧の 1 行 = 支出 1 件。特別費と自費は別の行 = 2026-12-18 利用者「自費の上乗せで分けたら」)
      const same = list?.find((x) => x.expenseId === e.expenseId && isPersonal(x) === isPersonal(e))
      if (same) {
        same.share += share
        same.amount += e.amount
      } else list?.push({ ...e, share })
    }
  }
  return byUser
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

/** 内訳の材料。prev = 前の記録(無ければ null)・diffBefore = 前の記録までの Σ(due − paid)。記録を月の順にたどって作る(walk) */
type Before = { prev: Payment | null; diffBefore: number }

/**
 * 表 TR の内訳(次の振込と、記録の内訳が同じ規則を使う)。advancesTotal = 今(記録なら記録したとき)の立て替えの和・
 * until = 一覧の終わり(記録の created_at。次の振込は null = 今まで)
 */
function breakdown({
  due,
  before,
  advancesTotal,
  advances,
  extrasTotal,
  personalTotal,
  extras,
  until,
}: {
  due: number
  before: Before
  advancesTotal: number
  advances: Advance[]
  extrasTotal: number
  personalTotal: number
  extras: ExtraShare[]
  until: string | null
}) {
  const { prev, diffBefore } = before
  const atPrev = prev?.advancesTotal ?? 0
  const extrasAtPrev = prev?.extrasTotal ?? 0
  const personalAtPrev = prev?.personalTotal ?? 0
  // 繰り越し(正 = 足りなかった分、負 = 多く振り込んだ・引ききれなかった立て替え)と、前の記録の後に増えた(負なら減った)立て替え・上乗せ
  const carried = diffBefore - atPrev + extrasAtPrev
  const advanceChange = advancesTotal - atPrev
  // 上乗せの増減は特別費と自費に分けて出す(和は上乗せ全体の増減)
  const personalChange = personalTotal - personalAtPrev
  const extraChange = extrasTotal - extrasAtPrev - personalChange
  // 前の記録の後に入れた・直したもの(確かめる一覧。境の同じ秒は後に数える。和は増減と合うとは限らない)
  const inWindow = (updatedAt: string) => (prev === null || updatedAt >= prev.createdAt) && (until === null || updatedAt < until)
  return {
    carried,
    advanceChange,
    extraChange,
    personalChange,
    amount: due + carried - advanceChange + extraChange + personalChange,
    advances: advances.filter((a) => inWindow(a.updatedAt)).map((a) => ({ expenseId: a.expenseId, occurredOn: a.occurredOn, storeName: a.storeName, amount: a.amount })),
    extras: extras
      .filter((x) => inWindow(x.updatedAt))
      .map((x) => ({ expenseId: x.expenseId, occurredOn: x.occurredOn, storeName: x.storeName, amount: x.amount, share: x.share, personal: isPersonal(x) })),
  }
}

/** 記録を月の順にたどり、各記録の内訳と、最後の記録の後の材料(次の振込が使う)を返す */
function walk(payments: Payment[], advances: Advance[], extras: ExtraShare[]) {
  const ordered = [...payments].sort((a, b) => (a.month < b.month ? -1 : 1))
  let before: Before = { prev: null, diffBefore: 0 }
  const records = []
  for (const p of ordered) {
    const { amount, ...rest } = breakdown({ due: p.due, before, advancesTotal: p.advancesTotal, advances, extrasTotal: p.extrasTotal, personalTotal: p.personalTotal, extras, until: p.createdAt })
    // expected = 記録したときの振り込む額(負もある = 引く額が多かった月)
    records.push({ month: p.month, due: p.due, paid: p.paid, createdAt: p.createdAt, expected: amount, ...rest })
    before = { prev: p, diffBefore: before.diffBefore + p.due - p.paid }
  }
  return { records, after: before }
}

/** 記録の内訳(表 TR の「記録の内訳」)。payments はその人の記録(順は問わない)、advances・extras はその人の今の立て替え・上乗せの全部。新しい月の順に返す */
export const recordedContributions = (payments: Payment[], advances: Advance[], extras: ExtraShare[]) => walk(payments, advances, extras).records.reverse()

/**
 * 表 AB: その人のまだ振り込まれていない上乗せ = 最後の記録の後に入れた特別費の、その人の分(記録が無ければ全部。境の同じ秒は後に数える)。
 * 記録の前に入れて後で直した特別費の増減は数えない(口座の内訳の 2 つの行から同じ額を除くための見込みで、へそくりは変わらない)
 */
export function pendingExtraShares(payments: Payment[], extras: ExtraShare[]): { expenseId: number; share: number }[] {
  const prev = latest(payments)
  return extras.filter((x) => prev === null || x.createdAt >= prev.createdAt).map((x) => ({ expenseId: x.expenseId, share: x.share }))
}

/** その人の上乗せの和(記録の extras_total に書く値) */
export const extrasTotalOf = (extras: ExtraShare[]) => extras.reduce((s, x) => s + x.share, 0)
/** その人の自費の上乗せの和(記録の personal_total に書く値) */
export const personalTotalOf = (extras: ExtraShare[]) => extrasTotalOf(extras.filter(isPersonal))

/**
 * 表 TR の 2〜4 行。month = 次の月(nextMonth)、contribution = その月に効く負担額。payments はその人の記録(順は問わない)、advances・extras はその人の今の立て替え・上乗せの全部。
 * 次に振り込む額 = 負担額 + 記録の差の和(due − paid) + 上乗せの和 − 立て替えの和 = 負担額 + carried − advanceChange + extraChange + personalChange
 */
export function nextContribution(month: string, contribution: number, payments: Payment[], advances: Advance[], extras: ExtraShare[]) {
  const advancesTotal = advances.reduce((s, a) => s + a.amount, 0)
  const { amount, carried, advanceChange, extraChange, personalChange, advances: list, extras: extraList } = breakdown({
    due: contribution,
    before: walk(payments, advances, extras).after,
    advancesTotal,
    advances,
    extrasTotal: extrasTotalOf(extras),
    personalTotal: personalTotalOf(extras),
    extras,
    until: null,
  })
  return { month, amount, carried, advanceChange, extraChange, personalChange, advances: list, extras: extraList }
}

/**
 * 表 AB の「今月分までのまだ入っていない振込」(1 人分)。next = 表 TR の次の振込(無ければ 0)。
 * = 次の振込のうち負担額でない分(前の差・上乗せ・立て替え。今月分を記録した後もここに残る) + 次の月から今月までの各月の負担額(記録していない月の分)
 */
export function receivableOf(next: { month: string; amount: number } | null, amounts: ContributionAmount[], thisMonth: string): number {
  if (next === null) return 0
  let total = next.amount - (contributionAt(amounts, next.month) ?? 0)
  for (let m = next.month; m <= thisMonth; m = addMonths(m, 1)) total += contributionAt(amounts, m) ?? 0
  return total
}
