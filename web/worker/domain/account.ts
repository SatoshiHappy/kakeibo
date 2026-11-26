// 口座の内訳(表 AB)。計算だけ(D1 を読まない)。正本: docs/設計/データと照合.md §4.17・表 AB
// 使える家計のお金 = 家計の口座の残高(最後の残高の更新 + その後の記録) − 楽天カードのまだ引き落とされていない額 + 今月分までのまだ入っていない振込
// これを結婚資金・取り置き・今月の分に分け、残りをへそくりにする
import { addMonths } from '../../shared/dates'
import { contributionAt, type ContributionAmount } from '../../shared/contributions'

/** 楽天カードの引き落としの日(楽天カードの案内「毎月末日までのご利用分を、翌月27日に請求」。休日の後ろ倒しは見込まない) */
export const CARD_DEBIT_DAY = '27'

/** 請求月 billingMonth の引き落としの日(YYYY-MM-DD) */
export const cardDebitOn = (billingMonth: string) => `${billingMonth}-${CARD_DEBIT_DAY}`

export type AccountInput = {
  /** 今日(日本時間の YYYY-MM-DD) */
  today: string
  /** 最後の残高の更新(無ければ null = 表 AB の AB1) */
  balance: { recordedOn: string; amount: number } | null
  /** 残高の更新の日より後に記録した振込(日 = 記録した日・額 = 振り込んだ額) */
  paymentsAfter: { on: string; paid: number }[]
  /** 口座からその日に出る支出(その他の家計。日・額) */
  bankExpenses: { on: string; amount: number }[]
  /** カードの支出(請求月・額)。引き落としの日 = 請求月の 27 日 */
  cardExpenses: { billingMonth: string; amount: number }[]
  /** 今月分までのまだ入っていない振込の和(上乗せ・立て替えの差し引き・前の差を含む。負もある) */
  receivable: number
  /** 結婚資金の月の額の履歴 */
  weddingFund: ContributionAmount[]
  /** 種類「結婚資金から」の今日までの支出の和 */
  weddingSpent: number
  /** 繰り越す商品カテゴリの、予算を入れた最初の月から今月までの予算の計 − 支出の計の和 */
  reserved: number
  /** 繰り越さない変動費の今月の予算の計 − 繰り越さない変動費の今月の支出 */
  monthRest: number
  /** 今月これから出る固定費(繰り返し入力の、明日から月末までの額。家計から出るもの) */
  fixedAhead: number
}

export type Account = {
  balance: { recordedOn: string; amount: number }
  /** 最後の残高の更新 + その後の記録の、今日の家計の口座の残高 */
  bankNow: number
  cardUnbilled: number
  receivable: number
  /** 使える家計のお金 */
  available: number
  wedding: number
  reserved: number
  thisMonth: number
  hesokuri: number
  /** 使える家計のお金が結婚資金に足りない額(足りていれば 0) */
  weddingShortage: number
}

/** 結婚資金 = 月の額の、最初の行の月から今月までの計(なしの月は 0) */
export function weddingTotal(fund: ContributionAmount[], thisMonth: string): number {
  const first = fund.reduce<string | null>((a, r) => (a === null || r.fromMonth < a ? r.fromMonth : a), null)
  let total = 0
  for (let m = first; m !== null && m <= thisMonth; m = addMonths(m, 1)) total += contributionAt(fund, m) ?? 0
  return total
}

/** 表 AB。残高の更新が無ければ null(AB1) */
export function account(i: AccountInput): Account | null {
  if (i.balance === null) return null
  const from = i.balance.recordedOn
  // 残高の更新の日の動きは残高に入っているとみなし、その翌日から今日までの動きを足す
  const within = (on: string) => on > from && on <= i.today
  const inflow = i.paymentsAfter.filter((p) => within(p.on)).reduce((s, p) => s + p.paid, 0)
  const bankOut = i.bankExpenses.filter((e) => within(e.on)).reduce((s, e) => s + e.amount, 0)
  const cardDebited = i.cardExpenses.filter((e) => within(cardDebitOn(e.billingMonth))).reduce((s, e) => s + e.amount, 0)
  const cardUnbilled = i.cardExpenses.filter((e) => cardDebitOn(e.billingMonth) > i.today).reduce((s, e) => s + e.amount, 0)
  const bankNow = i.balance.amount + inflow - bankOut - cardDebited
  const available = bankNow - cardUnbilled + i.receivable
  const wedding = weddingTotal(i.weddingFund, i.today.slice(0, 7)) - i.weddingSpent
  const thisMonth = i.monthRest + i.fixedAhead
  return {
    balance: i.balance,
    bankNow,
    cardUnbilled,
    receivable: i.receivable,
    available,
    wedding,
    reserved: i.reserved,
    thisMonth,
    hesokuri: available - wedding - i.reserved - thisMonth,
    weddingShortage: Math.max(wedding - available, 0),
  }
}
