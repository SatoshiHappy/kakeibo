// 「この月から効く額」の履歴で持つ設定(予算 §1.4・負担額 §1.20)の画面の計算(DOM を使わない)
import { monthLabel } from './format'

/** 先の月の額も入れられるように、月の切り替えは今月から 12 か月先まで進める */
export const EFFECTIVE_AHEAD = 12

/**
 * 月 month に効く額が、どの月から続いているか(予算・負担額の画面の各行に添える)。
 * fromMonth = その月に効く行の月(行が無ければ null)。なしの行(amount = NULL)でも同じ
 */
export function fromMonthText(fromMonth: string | null, month: string): string {
  if (fromMonth === null) return 'まだ入れていない'
  return fromMonth === month ? 'この月から' : `${monthLabel(fromMonth)}から`
}
