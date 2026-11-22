// 金融機関の明細の取り込みの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.10
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { IMPORT_BY_KEY } from '../parts'
import { read } from '../run'

/** 取り込み(鍵 importKey)で入れた明細データの行き先の数 */
export const importDestinations = read(
  `SELECT SUM(expense_origin = 'person') AS person, SUM(expense_origin = 'statement_purchase') AS statement
   FROM card_charges WHERE import_id = ${IMPORT_BY_KEY}`,
  z.strictObject({ person: intOrNull, statement: intOrNull }),
  (importKey: string) => [importKey],
)

/** 取り込み済みの請求月(新しい順)と、最後に取り込んだ時刻・明細データの数 */
export const importedMonths = read(
  `SELECT s.billing_month, MAX(s.imported_at) AS last, (SELECT COUNT(*) FROM card_charges ch WHERE ch.billing_month = s.billing_month) AS rows
   FROM statement_imports s GROUP BY s.billing_month ORDER BY s.billing_month DESC`,
  z.strictObject({ billing_month: text, last: text, rows: int }),
)
