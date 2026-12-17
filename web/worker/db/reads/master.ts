// 商品カテゴリ・予算・集計の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.3・§4.1・§4.2・§4.4・§4.11
import { z } from 'zod'
import { flag, int, intOrNull, text, textOrNull } from '../columns'
import { addMonths } from '../../../shared/dates'
import { BUDGET_FROM_SQL, BUDGET_SQL, COUNTED_SQL } from '../parts'
import { read } from '../run'

/** 商品カテゴリと、month に効く予算とその行の月(どの月から続く額か) */
export const itemCategoryPrefs = read(
  `SELECT c.id, c.name, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole, c.carries_over AS carriesOver,
          ${BUDGET_SQL} AS budget, ${BUDGET_FROM_SQL} AS budgetFrom
   FROM item_categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  z.strictObject({ id: int, name: text, kind: text, retired: flag, systemRole: textOrNull, carriesOver: flag, budget: intOrNull, budgetFrom: textOrNull }),
  (month: string) => [month, month],
)

/**
 * 行は商品カテゴリと区分(表 BD)の組: 商品カテゴリごとに自分の種類の行(家計費の商品の額と予算)を 1 つと、期間に家計費でない商品があれば区分ごとの行(予算は null)。
 * 全部の商品カテゴリの、期間 [start, start の months か月後)(range が null なら通算)の額と、budgetMonth に効く予算
 * (budgetMonth が null なら budget は null)。期間・予算の月の有無は束ねる値で分ける(文は 1 つ)。
 * 通算も期間で渡す(0000-01-01 から、どの日付より後の '9999-12-32' の前まで)。条件を `? IS NULL OR …` にすると日付の索引を使えないため
 */
/** 月の範囲(両端の月を含む。YYYY-MM) */
export type MonthRange = { from: string; to: string }

export const itemCategoryAmountRows = read(
  `WITH spent AS (
     SELECT n.category_id, n.kind, SUM(n.amount) AS total
     FROM ${COUNTED_SQL} n
     WHERE n.occurred_on >= ? AND n.occurred_on < ?
     GROUP BY n.category_id, n.kind
   )
   SELECT itemCategoryId, name, kind, retired, amount, budget FROM (
     SELECT c.id AS itemCategoryId, c.name, c.kind, c.retired_at IS NOT NULL AS retired,
            COALESCE((SELECT s.total FROM spent s WHERE s.category_id = c.id AND s.kind = c.kind), 0) AS amount,
            ${BUDGET_SQL} AS budget, c.sort_order, 0 AS class_order
     FROM item_categories c
     UNION ALL
     SELECT c.id, c.name, s.kind, c.retired_at IS NOT NULL, s.total, NULL, c.sort_order, 1
     FROM spent s JOIN item_categories c ON c.id = s.category_id
     WHERE s.kind <> c.kind
   )
   ORDER BY sort_order, itemCategoryId, class_order, kind`,
  z.strictObject({ itemCategoryId: int, name: text, kind: text, retired: flag, amount: int, budget: intOrNull }),
  (range: MonthRange, budgetMonth: string | null) => [`${range.from}-01`, `${addMonths(range.to, 1)}-01`, budgetMonth],
)

/** 月 [from, to] の、月・商品カテゴリ・区分(表 BD)ごとの額の和 */
export const trendPoints = read(
  `SELECT substr(n.occurred_on, 1, 7) AS month, n.category_id AS itemCategoryId, n.kind, SUM(n.amount) AS amount
   FROM ${COUNTED_SQL} n
   WHERE n.occurred_on >= ? AND n.occurred_on < date(?, '+1 month')
   GROUP BY month, n.category_id, n.kind ORDER BY month, n.category_id, n.kind`,
  z.strictObject({ month: text, itemCategoryId: int, kind: text, amount: int }),
  (from: string, to: string) => [`${from}-01`, `${to}-01`],
)
