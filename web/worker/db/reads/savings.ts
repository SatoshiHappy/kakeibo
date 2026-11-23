// へそくりの読み(ホーム §4.13・推移 §4.1)。正本: docs/設計/データと照合.md §4.13
import { z } from 'zod'
import { int, text } from '../columns'
import { BUDGET_OF_MONTH_SQL, COUNTED_SQL } from '../parts'
import { read } from '../run'

/** 種類が kinds の商品カテゴリに予算を入れた最初の月(額が NULL でない行のいちばん古い from_month。無ければ行が無い) */
export const firstBudgetMonth = read(
  'SELECT MIN(b.from_month) AS month FROM budgets b JOIN item_categories c ON c.id = b.category_id WHERE b.amount IS NOT NULL AND c.kind IN (SELECT value FROM json_each(?)) HAVING MIN(b.from_month) IS NOT NULL',
  z.strictObject({ month: text }),
  (kinds: string[]) => [JSON.stringify(kinds)],
)

/** 種類が kinds の商品カテゴリの、月ごとの効く予算の計(予算の行のいちばん古い月から thisMonth まで。効く予算は BUDGET_SQL と同じ部品) */
export const monthlyBudgetTotals = read(
  `WITH RECURSIVE months(m) AS (
     SELECT MIN(b.from_month) FROM budgets b JOIN item_categories c ON c.id = b.category_id WHERE c.kind IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT strftime('%Y-%m', m || '-01', '+1 month') FROM months WHERE m < ?
   )
   SELECT months.m AS month, COALESCE(SUM(${BUDGET_OF_MONTH_SQL}), 0) AS budget
   FROM months JOIN item_categories c ON c.kind IN (SELECT value FROM json_each(?))
   WHERE months.m IS NOT NULL
   GROUP BY months.m`,
  z.strictObject({ month: text, budget: int }),
  (kinds: string[], thisMonth: string) => [JSON.stringify(kinds), thisMonth, JSON.stringify(kinds)],
)

/** 種類が kinds の商品の、月・種類ごとの額の和(thisMonth の終わりまで) */
export const monthlySumsOfKinds = read(
  `SELECT substr(n.occurred_on, 1, 7) AS month, n.kind, SUM(n.amount) AS amount
   FROM ${COUNTED_SQL} n
   WHERE n.kind IN (SELECT value FROM json_each(?)) AND n.occurred_on < date(?, '+1 month')
   GROUP BY month, n.kind`,
  z.strictObject({ month: text, kind: text, amount: int }),
  (kinds: string[], thisMonth: string) => [JSON.stringify(kinds), `${thisMonth}-01`],
)
