// 口座の内訳の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.17・表 AB
import { z } from 'zod'
import { int, text } from '../columns'
import { AMOUNT_OF_KINDS_SQL, AMOUNT_SQL, BUDGET_OF_MONTH_SQL, BUDGET_SQL, COUNTED_SQL, HOUSEHOLD_ACCOUNT_SQL } from '../parts'
import { read } from '../run'

/**
 * 家計の口座の、内訳を固めた残高の行(§1.24)のうち最も新しい行(最も新しい日。同じ日なら後に入れた行)と、その内訳。無ければ 0 行。
 * 内訳の無い行(移行 0015 の前に入れた行)は使わない
 */
export const latestAccount = read(
  `SELECT b.recorded_on, b.amount, s.emergency, s.wedding, s.fixed, s.card_unbilled, s.receivable, s.reserved, s.budget_rest
   FROM asset_balances b JOIN account_snapshots s ON s.balance_id = b.id
   WHERE b.asset_id = ${HOUSEHOLD_ACCOUNT_SQL} ORDER BY b.recorded_on DESC, b.id DESC LIMIT 1`,
  z.strictObject({
    recorded_on: text,
    amount: int,
    emergency: int,
    wedding: int,
    fixed: int,
    card_unbilled: int,
    receivable: int,
    reserved: int,
    budget_rest: int,
  }),
)

/**
 * カードの支出(決済方法の account_flow = card)1 件ずつの id・請求月・額と、その中の種類が extraKinds(表 M の topUp)・weddingKinds(fromWedding)の商品の額の和(請求月が fromMonth 以後)。
 * 請求月 = 紐づいた明細データの請求月(手数料の支出は元の明細データの請求月)。明細データが無ければ利用月の翌月(楽天カードの月末締め)
 */
export const cardExpensesByBilling = read(
  `SELECT b.id, b.billing_month, b.amount, b.extra, b.wedding
   FROM (SELECT e.id, COALESCE((SELECT MIN(sr.billing_month) FROM statement_rows sr WHERE sr.entry_id = e.id),
                         (SELECT sr.billing_month FROM statement_rows sr WHERE sr.id = e.fee_row_id),
                         strftime('%Y-%m', e.occurred_on, 'start of month', '+1 month')) AS billing_month,
                COALESCE(${AMOUNT_SQL}, 0) AS amount,
                ${AMOUNT_OF_KINDS_SQL} AS extra,
                ${AMOUNT_OF_KINDS_SQL} AS wedding
         FROM entries e JOIN payment_methods p ON p.code = e.payment_method
         WHERE e.kind = 'expense' AND p.account_flow = 'card') b
   WHERE b.billing_month >= ?`,
  z.strictObject({ id: int, billing_month: text, amount: int, extra: int, wedding: int }),
  (extraKinds: string[], weddingKinds: string[], fromMonth: string) => [JSON.stringify(extraKinds), JSON.stringify(weddingKinds), fromMonth],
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
 * 残り予算 = 繰り越さない商品カテゴリ(種類が kinds)の max(今月の効く予算の計 − 今月の支出の計, 0)。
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
 * 固定費 = 種類が kinds(表 M の fixedLine)の繰り返し入力のうち、家計の口座・カードから出るもの(account_flow がある)の、次の日が until(残高を入れた日の 1 か月後 = domain の aMonthLater)以前の額の和。
 * まだ支出を作っていない分は、今日が次の日(毎日の判定の前)でも判定が遅れた分でも、これから出るものとして数える(作ると次の日が来月へ進むので 2 度数えない。§4.17)
 */
export const fixedWithinAMonth = read(
  `SELECT COALESCE(SUM(r.amount), 0) AS amount
   FROM recurring_entries r JOIN item_categories c ON c.id = r.category_id JOIN payment_methods p ON p.code = r.payment_method
   WHERE r.kind = 'expense' AND r.ended_at IS NULL AND p.account_flow IS NOT NULL AND c.kind IN (SELECT value FROM json_each(?))
     AND r.next_on <= ?`,
  z.strictObject({ amount: int }),
  (kinds: string[], until: string) => [JSON.stringify(kinds), until],
)
