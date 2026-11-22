// 商品カテゴリ・予算・集計の口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.3・§4.1・§4.2・§4.4・§4.11
import { z } from 'zod'
import { flag, int, intOrNull, text, textOrNull } from '../columns'
import { addMonths } from '../../time'
import { read } from '../run'

/** 商品カテゴリと、month に効く予算 */
export const categoryPrefs = read(
  `SELECT c.id, c.name, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole,
          (SELECT b.amount FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ? ORDER BY b.from_month DESC LIMIT 1) AS budget
   FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  z.strictObject({ id: int, name: text, kind: text, retired: flag, systemRole: textOrNull, budget: intOrNull }),
  (month: string) => [month],
)

/**
 * 全部の商品カテゴリの、期間 [start, start の months か月後)(range が null なら通算)の額と、budgetMonth に効く予算
 * (budgetMonth が null なら budget は null)。期間・予算の月の有無は束ねる値で分ける(文は 1 つ)。
 * 通算も期間で渡す(0000-01-01 から、どの日付より後の '9999-12-32' の前まで)。条件を `? IS NULL OR …` にすると日付の索引を使えないため
 */
export const categoryAmountRows = read(
  `WITH spent AS (
     SELECT i.category_id, SUM(i.amount) AS total
     FROM items i JOIN expenses e ON e.id = i.expense_id
     WHERE e.spent_on >= ? AND e.spent_on < ?
     GROUP BY i.category_id
   )
   SELECT c.id AS categoryId, c.name, c.kind, c.retired_at IS NOT NULL AS retired, COALESCE(spent.total, 0) AS amount,
          (SELECT b.amount FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ? ORDER BY b.from_month DESC LIMIT 1) AS budget
   FROM categories c LEFT JOIN spent ON spent.category_id = c.id
   ORDER BY c.sort_order, c.id`,
  z.strictObject({ categoryId: int, name: text, kind: text, retired: flag, amount: int, budget: intOrNull }),
  (range: { start: string; months: 1 | 12 } | null, budgetMonth: string | null) =>
    range ? [range.start, `${addMonths(range.start.slice(0, 7), range.months)}-01`, budgetMonth] : ['0000-01-01', '9999-12-32', budgetMonth],
)

/** 月 [from, to] の、月・商品カテゴリごとの額の和 */
export const trendPoints = read(
  `SELECT substr(e.spent_on, 1, 7) AS month, i.category_id AS categoryId, c.kind, SUM(i.amount) AS amount
   FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
   WHERE e.spent_on >= ? AND e.spent_on < date(?, '+1 month')
   GROUP BY month, i.category_id ORDER BY month, i.category_id`,
  z.strictObject({ month: text, categoryId: int, kind: text, amount: int }),
  (from: string, to: string) => [`${from}-01`, `${to}-01`],
)
