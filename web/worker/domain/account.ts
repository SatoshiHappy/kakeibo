// 口座の内訳(表 AB・表 AD)。計算だけ(D1 を読まない)。正本: docs/設計/データと照合.md §4.17・表 AB
// 残高を入れたときに内訳を固め(snapshotOf)、次に入れるまでその値からへそくりを出す(account)。
// へそくり = 口座残高 − もしもの時のお金 − 結婚資金 − 固定費 − 今月の支出 + 振込予定 − 取り置き − 残り予算
import { addDays, addMonths, weekdayOf } from '../../shared/dates'
import { contributionAt, type ContributionAmount } from '../../shared/contributions'

/** 楽天カードの引き落としの日(楽天カードの案内「毎月末日までのご利用分を、翌月27日に請求」) */
export const CARD_DEBIT_DAY = '27'

/**
 * 請求月 billingMonth の引き落としの日(YYYY-MM-DD)。27 日が土曜なら月曜(+2 日)、日曜なら月曜(+1 日)にずらす。
 * 祝日はずらさない(代償: 祝日の 27 日の翌日に残高を入れると、まだ引き落とされていない額を済んだとみなす。§4.17)
 */
export function cardDebitOn(billingMonth: string): string {
  const day = `${billingMonth}-${CARD_DEBIT_DAY}`
  const weekday = weekdayOf(day)
  return weekday === 6 ? addDays(day, 2) : weekday === 0 ? addDays(day, 1) : day
}

/**
 * 固定費を数える最後の日(残高を入れた日 today の 1 か月後の同じ日。その月に無い日なら月末。2026-11-27 ユーザー回答「これから1か月の分」)
 */
export function aMonthLater(today: string): string {
  const month = addMonths(today.slice(0, 7), 1)
  const lastDay = addDays(`${addMonths(month, 1)}-01`, -1)
  const day = `${month}-${today.slice(8)}`
  return day > lastDay ? lastDay : day
}

export type SnapshotInput = {
  /** もしもの時のお金(§1.26。入れていなければ 0) */
  emergency: number
  /** 残高を入れた日(日本時間の今日。YYYY-MM-DD) */
  today: string
  /** カードの支出 1 件ずつ(支出の id・請求月・額・その中の特別費の額・結婚資金からの額)。引き落としの日 = 請求月の 27 日(土日は月曜にずらす = cardDebitOn) */
  cardExpenses: { id: number; billingMonth: string; amount: number; extra: number; wedding: number }[]
  /** 今月分までのまだ入っていない振込の和(上乗せ・立て替えの差し引き・前の差を含む。負もある) */
  receivable: number
  /** receivable の中の、まだ振り込まれていない特別費の上乗せ(支出の id ごとの、全員の分の和。最後の記録の後に入れた特別費 = pendingExtraShares) */
  pendingExtras: Map<number, number>
  /** 結婚資金の月の額の履歴 */
  weddingFund: ContributionAmount[]
  /** 種類「結婚資金から」の今日までの商品の額の和 */
  weddingSpent: number
  /** 繰り越す商品カテゴリの、予算を入れた最初の月から今月までの予算の計 − 支出の計の和 */
  reserved: number
  /** max(繰り越さない変動費の今月の予算の計 − 今月の支出, 0) */
  budgetRest: number
  /** 今日から 1 か月の間(aMonthLater まで)に出る分のうち、まだ支出を作っていない固定費(繰り返し入力。家計の口座・カードから出るもの) */
  fixed: number
}

/** 残高を入れたときに固める内訳(account_snapshots の 1 行) */
export type Snapshot = { emergency: number; wedding: number; fixed: number; cardUnbilled: number; receivable: number; reserved: number; budgetRest: number }

export type Account = Snapshot & {
  balance: { recordedOn: string; amount: number }
  hesokuri: number
  /** 口座残高からもしもの時のお金を除いた額が、結婚資金に足りない額(足りていれば 0。結婚資金の額まで = もしもの時のお金の足りない分は数えない) */
  weddingShortage: number
}

/** 結婚資金の月の額の、最初の行の月から今月までの計(なしの月は 0) */
export function weddingTotal(fund: ContributionAmount[], thisMonth: string): number {
  const first = fund.reduce<string | null>((a, r) => (a === null || r.fromMonth < a ? r.fromMonth : a), null)
  let total = 0
  for (let m = first; m !== null && m <= thisMonth; m = addMonths(m, 1)) total += contributionAt(fund, m) ?? 0
  return total
}

/**
 * 表 AD の AD1: 残高を入れたときの内訳。引き落とし前のカードの支出(引き落としの日が今日以後)のうち、
 * 特別費は全部を今月の支出から除き(2026-11-27 ユーザー回答「楽天カードだろうとも特別費は除外するべき」)、1 件ずつ、まだ振り込まれていない上乗せの分(その特別費の額まで)を振込予定からも除く。
 * 結婚資金からは今月の支出から除いて結婚資金に足す(へそくりを変えない)
 */
export function snapshotOf(i: SnapshotInput): Snapshot {
  const unbilled = i.cardExpenses.filter((e) => cardDebitOn(e.billingMonth) >= i.today)
  const sum = (pick: (e: SnapshotInput['cardExpenses'][number]) => number) => unbilled.reduce((s, e) => s + pick(e), 0)
  const extra = sum((e) => e.extra)
  const pendingExtra = sum((e) => Math.max(Math.min(e.extra, i.pendingExtras.get(e.id) ?? 0), 0))
  const wedding = sum((e) => e.wedding)
  return {
    emergency: i.emergency,
    wedding: weddingTotal(i.weddingFund, i.today.slice(0, 7)) - i.weddingSpent + wedding,
    fixed: i.fixed,
    cardUnbilled: sum((e) => e.amount) - extra - wedding,
    receivable: i.receivable - pendingExtra,
    reserved: i.reserved,
    budgetRest: i.budgetRest,
  }
}

/** 表 AB: 入れた残高と固めた内訳から、へそくりと結婚資金に足りない額を出す */
export function account(balance: { recordedOn: string; amount: number }, s: Snapshot): Account {
  return {
    balance,
    ...s,
    hesokuri: balance.amount - s.emergency - s.wedding - s.fixed - s.cardUnbilled + s.receivable - s.reserved - s.budgetRest,
    weddingShortage: Math.max(Math.min(s.wedding, s.wedding - (balance.amount - s.emergency)), 0),
  }
}
