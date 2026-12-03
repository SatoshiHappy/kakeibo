// 金融機関の明細の取り込みの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.10
import { z } from 'zod'
import { intOrNull, text } from '../columns'
import { BY_PERSON_ORIGINS, IMPORT_BY_KEY, STANDS_FOR_ROW_ORIGINS } from '../parts'
import { read } from '../run'

/** 取り込み(鍵 importKey)で入れた明細データの行き先の数 */
export const importDestinations = read(
  `SELECT SUM(entry_origin IN ${BY_PERSON_ORIGINS}) AS person, SUM(entry_origin IN ${STANDS_FOR_ROW_ORIGINS}) AS statement
   FROM statement_rows WHERE import_id = ${IMPORT_BY_KEY}`,
  z.strictObject({ person: intOrNull, statement: intOrNull }),
  (importKey: string) => [importKey],
)

/** 取り込み先ごとの、取り込んだいちばん新しい請求月と最後に取り込んだ時刻(取り込み先の code の順) */
export const latestImports = read(
  `SELECT source, MAX(billing_month) AS billing_month, MAX(imported_at) AS last
   FROM statement_imports WHERE billing_month IS NOT NULL GROUP BY source ORDER BY source`,
  z.strictObject({ source: text, billing_month: text, last: text }),
)
