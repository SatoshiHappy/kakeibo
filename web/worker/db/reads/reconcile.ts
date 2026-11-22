// 突き合わせの読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §3.0
import { z } from 'zod'
import { int, text } from '../columns'
import { read } from '../run'

/** 日付が [from, to] の紐づいていない人の支出と額。書く文が自然な鍵で指すので、鍵の列も読む */
export const freeExpensesInRange = read(
  `SELECT e.id, e.client_request_id, e.spent_on, pm.card_compatible, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount
   FROM expenses e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.origin = 'person' AND e.spent_on BETWEEN ? AND ?
     AND NOT EXISTS (SELECT 1 FROM card_charges c WHERE c.expense_id = e.id)`,
  z.strictObject({ id: int, client_request_id: text, spent_on: text, card_compatible: int, amount: int }),
  (from: string, to: string) => [from, to],
)

/** 利用日が [from, to] の明細データの「別の買い物」の組 */
export const rejectionsInRange = read(
  `SELECT mr.card_charge_id, mr.expense_id FROM match_rejections mr
   JOIN card_charges c ON c.id = mr.card_charge_id WHERE c.used_on BETWEEN ? AND ?`,
  z.strictObject({ card_charge_id: int, expense_id: int }),
  (from: string, to: string) => [from, to],
)
