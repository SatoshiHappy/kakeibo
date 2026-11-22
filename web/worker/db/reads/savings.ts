// へそくりの読み(ホーム §4.13・推移 §4.1)。正本: docs/設計/データと照合.md §4.13
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { COUNTED_SQL } from '../parts'
import { read } from '../run'

/** 種類が kinds の商品カテゴリの予算の行 */
export const budgetsOfKinds = read(
  'SELECT b.category_id AS categoryId, b.from_month AS fromMonth, b.amount FROM budgets b JOIN item_categories c ON c.id = b.category_id WHERE c.kind IN (SELECT value FROM json_each(?))',
  z.strictObject({ categoryId: int, fromMonth: text, amount: intOrNull }),
  (kinds: string[]) => [JSON.stringify(kinds)],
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
