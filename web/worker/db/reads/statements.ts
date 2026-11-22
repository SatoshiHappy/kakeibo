// 金融機関の明細の取り込みの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.10
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { BY_PERSON_ORIGINS, IMPORT_BY_KEY, STANDS_FOR_ROW_ORIGINS } from '../parts'
import { read } from '../run'

/** 取り込み(鍵 importKey)で入れた明細データの行き先の数 */
export const importDestinations = read(
  `SELECT SUM(entry_origin IN ${BY_PERSON_ORIGINS}) AS person, SUM(entry_origin IN ${STANDS_FOR_ROW_ORIGINS}) AS statement
   FROM statement_rows WHERE import_id = ${IMPORT_BY_KEY}`,
  z.strictObject({ person: intOrNull, statement: intOrNull }),
  (importKey: string) => [importKey],
)

/** 取り込み済みの請求月(新しい順)と、最後に取り込んだ時刻・明細データの数 */
export const importedMonths = read(
  `SELECT s.billing_month, MAX(s.imported_at) AS last, (SELECT COUNT(*) FROM statement_rows ch WHERE ch.billing_month = s.billing_month) AS rows
   FROM statement_imports s WHERE s.billing_month IS NOT NULL GROUP BY s.billing_month ORDER BY s.billing_month DESC`,
  z.strictObject({ billing_month: text, last: text, rows: int }),
)
