// 口座の内訳の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.17・表 AB
import { z } from 'zod'
import { int, text } from '../columns'
import { AMOUNT_SQL, BUDGET_OF_MONTH_SQL, BUDGET_SQL, COUNTED_SQL } from '../parts'
import { read } from '../run'

/** 振込の記録の時刻と振り込んだ額(記録した日に口座へ入ったとみなす) */
export const paymentTimes = read('SELECT created_at, paid FROM contribution_payments', z.strictObject({ created_at: text, paid: int }))

/** 口座からその日に出る支出(決済方法の account_flow = bank)の、日 after より後の日と額 */
export const bankExpensesAfter = read(
  `SELECT e.occurred_on, COALESCE(${AMOUNT_SQL}, 0) AS amount
   FROM entries e JOIN payment_methods p ON p.code = e.payment_method
   WHERE e.kind = 'expense' AND p.account_flow = 'bank' AND e.occurred_on > ?`,
  z.strictObject({ occurred_on: text, amount: int }),
  (after: string) => [after],
)

/**
 * カードの支出(決済方法の account_flow = card)の、請求月ごとの額の和(請求月が fromMonth 以後)。
 * 請求月 = 紐づいた明細データの請求月(手数料の支出は元の明細データの請求月)。明細データが無ければ利用月の翌月(楽天カードの月末締め)
 */
export const cardExpensesByBilling = read(
  `SELECT b.billing_month, SUM(b.amount) AS amount
   FROM (SELECT COALESCE((SELECT MIN(sr.billing_month) FROM statement_rows sr WHERE sr.entry_id = e.id),
                         (SELECT sr.billing_month FROM statement_rows sr WHERE sr.id = e.fee_row_id),
                         strftime('%Y-%m', e.occurred_on, 'start of month', '+1 month')) AS billing_month,
                COALESCE(${AMOUNT_SQL}, 0) AS amount
         FROM entries e JOIN payment_methods p ON p.code = e.payment_method
         WHERE e.kind = 'expense' AND p.account_flow = 'card') b
   WHERE b.billing_month >= ?
   GROUP BY b.billing_month`,
  z.strictObject({ billing_month: text, amount: int }),
  (fromMonth: string) => [fromMonth],
)

/** 種類が kinds(表 M の fromWedding)の商品の、日 until までの額の和 */
export const spentOfKindsUntil = read(
  `SELECT COALESCE(SUM(n.amount), 0) AS amount FROM ${COUNTED_SQL} n WHERE n.kind IN (SELECT value FROM json_each(?)) AND n.occurred_on <= ?`,
  z.strictObject({ amount: int }),
  (kinds: string[], until: string) => [JSON.stringify(kinds), until],
)

/**
 * 取り置き = 繰り越す商品カテゴリ(種類が kinds = 表 M の monthly)の、予算を入れた最初の月から thisMonth までの効く予算の計 − 同じ期間の支出の計。
 * 効く予算は BUDGET_OF_MONTH_SQL(予算を入れる前の月は NULL で数えない)。最初の月が thisMonth より後の商品カテゴリ(先の月にだけ予算を入れた)は月の並びの始まりに使わない
 */
export const carriedReserve = read(
  `WITH RECURSIVE carry AS (
     SELECT c.id, (SELECT MIN(b.from_month) FROM budgets b WHERE b.category_id = c.id AND b.amount IS NOT NULL) AS first_month
     FROM item_categories c WHERE c.carries_over = 1 AND c.kind IN (SELECT value FROM json_each(?))
   ),
   months(m) AS (
     SELECT MIN(first_month) FROM carry WHERE first_month <= ?
     UNION ALL
     SELECT strftime('%Y-%m', m || '-01', '+1 month') FROM months WHERE m < ?
   )
   SELECT COALESCE((SELECT SUM(${BUDGET_OF_MONTH_SQL}) FROM months JOIN item_categories c ON c.id IN (SELECT id FROM carry) WHERE months.m IS NOT NULL), 0)
        - COALESCE((SELECT SUM(n.amount) FROM ${COUNTED_SQL} n JOIN carry ON carry.id = n.category_id
                    WHERE carry.first_month IS NOT NULL AND n.occurred_on >= carry.first_month || '-01' AND n.occurred_on < date(? || '-01', '+1 month')), 0) AS reserved`,
  z.strictObject({ reserved: int }),
  (kinds: string[], thisMonth: string) => [JSON.stringify(kinds), thisMonth, thisMonth, thisMonth],
)

/**
 * 今月の分のうち、繰り越さない商品カテゴリ(種類が kinds)の max(今月の効く予算の計 − 今月の支出の計, 0)。
 * 合計で見る(超えた商品カテゴリの分を、ほかの商品カテゴリの残りで埋める = 表 P と同じ)。合計で超えた分は取っておかないので、使った時点でへそくりが減る
 */
export const monthRestNotCarried = read(
  `SELECT MAX(COALESCE((SELECT SUM(${BUDGET_SQL}) FROM item_categories c WHERE c.carries_over = 0 AND c.kind IN (SELECT value FROM json_each(?))), 0)
        - COALESCE((SELECT SUM(n.amount) FROM ${COUNTED_SQL} n JOIN item_categories k ON k.id = n.category_id
                    WHERE k.carries_over = 0 AND n.kind IN (SELECT value FROM json_each(?)) AND n.occurred_on >= ? || '-01' AND n.occurred_on < date(? || '-01', '+1 month')), 0), 0) AS rest`,
  z.strictObject({ rest: int }),
  (kinds: string[], thisMonth: string) => [thisMonth, JSON.stringify(kinds), JSON.stringify(kinds), thisMonth, thisMonth],
)

/**
 * 今月これから出る固定費 = 種類が kinds(表 M の fixedLine)の繰り返し入力のうち、家計の口座から出るもの(account_flow がある)の、次の日が (balanceOn, monthEnd] の額の和。
 * 残高の日より後なら、今日が次の日の分(毎日の判定がまだ作っていない)と判定が遅れた分も入れる(作ると次の日が来月へ進むので 2 度数えない)。
 * 残高の日以前の分は、その日の残高に入っているとみなす(表 AB の「残高の日の動きは残高に入っている」と同じ)
 */
export const fixedAheadThisMonth = read(
  `SELECT COALESCE(SUM(r.amount), 0) AS amount
   FROM recurring_entries r JOIN item_categories c ON c.id = r.category_id JOIN payment_methods p ON p.code = r.payment_method
   WHERE r.kind = 'expense' AND r.ended_at IS NULL AND p.account_flow IS NOT NULL AND c.kind IN (SELECT value FROM json_each(?))
     AND r.next_on > ? AND r.next_on <= ?`,
  z.strictObject({ amount: int }),
  (kinds: string[], balanceOn: string, monthEnd: string) => [JSON.stringify(kinds), balanceOn, monthEnd],
)
