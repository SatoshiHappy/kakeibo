// へそくりの月ごとの点の形(口の応答・画面・テストが同じ型を使う)。正本: docs/設計/データと照合.md §4.1・§4.13・表 I

export type SavingsMonth = {
  month: string
  /** 毎月変わる商品カテゴリの予算の計 */
  budget: number
  /** 毎月変わる支出 */
  spent: number
  /** へそくり = budget − spent。予算の計が 0 の月は null(表 P の P2・P4) */
  saved: number | null
  /** 貯蓄から引く種類の支出(表 Z。返品が上回れば負) */
  withdrawn: number
  /** その月の終わりまでの累計。今月は見込み(今月のへそくりを足す) */
  cumulative: number
  /** 今月(終わっていない = 見込み) */
  estimated: boolean
}
