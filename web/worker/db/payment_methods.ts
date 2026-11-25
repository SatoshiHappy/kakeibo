// 決済方法(payment_methods)。正本: docs/設計/データと照合.md §1.5
import { z } from 'zod'
import { flag, int, text } from './columns'
import { read } from './run'

/** 選べる決済方法(code・label)の並び */
export const methodLabels = read('SELECT code, label FROM payment_methods ORDER BY sort_order', z.strictObject({ code: text, label: text }))

/** 一覧の画面の決済方法(金融機関の明細が来るか付き) */
export const methodsWithStatementExpected = read(
  'SELECT code, label, statement_expected FROM payment_methods ORDER BY sort_order',
  z.strictObject({ code: text, label: text, statement_expected: int }),
)

/** 確かめて保存の画面の決済方法(カードと合うか付き) */
export const methodsWithCardCompatible = read(
  'SELECT code, label, card_compatible FROM payment_methods ORDER BY sort_order',
  z.strictObject({ code: text, label: text, card_compatible: int }),
)

/** その決済方法のカードと合うか(card_compatible)。無ければ 0 行 */
export const cardCompatibleOf = read('SELECT card_compatible FROM payment_methods WHERE code = ?', z.strictObject({ card_compatible: int }), (code: string) => [code])

/** その決済方法があれば 1 行 */
export const methodExists = read('SELECT 1 AS ok FROM payment_methods WHERE code = ?', z.strictObject({ ok: flag }), (code: string) => [code])

/** 支払元の判定に使う決済方法の値(表 PF)。無ければ 0 行 */
export const methodForPaidFrom = read(
  'SELECT code, card_compatible, selectable FROM payment_methods WHERE code = ?',
  z.strictObject({ code: text, card_compatible: int, selectable: int }),
  (code: string) => [code],
)

/** 支払元の選択肢に出す決済方法(表 PF。並びの順) */
export const selectableMethods = read('SELECT code, label FROM payment_methods WHERE selectable = 1 ORDER BY sort_order', z.strictObject({ code: text, label: text }))
