// 振込の画面の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 TR
import { z } from 'zod'
import { int, text } from '../columns'
import { ADVANCE_OWNER_SQL, AMOUNT_SQL, COUNTED_SQL } from '../parts'
import { read } from '../run'

/** 立て替え = 出る資産が人の財布の支出(全部の期間。名義の人・買った日の順)。updated_at = 入れた・直した時刻(表 TR の境) */
export const advances = read(
  `SELECT ${ADVANCE_OWNER_SQL} AS owner_id, e.id, e.occurred_on, e.store_name, e.updated_at, ${AMOUNT_SQL} AS amount
   FROM entries e
   WHERE e.kind = 'expense' AND ${ADVANCE_OWNER_SQL} IS NOT NULL
   ORDER BY owner_id, e.occurred_on, e.id`,
  z.strictObject({ owner_id: int, id: int, occurred_on: text, store_name: text, updated_at: text, amount: int }),
)

/**
 * 特別費 = 上乗せする種類(表 M の topUp。kinds = kindsWith('topUp') の JSON)の商品を持つ支出と、その商品の額の和(買った日の順)。
 * 誰が払ったかによらない(表 TX)。振込の外で精算済みの支出(extra_settlements)は数えない(表 TS)。updated_at = 入れた・直した時刻(表 TR の境)・created_at = 入れた時刻(まだ振り込まれていない上乗せの境 = 表 AB)
 */
export const extras = read(
  `SELECT e.id, e.occurred_on, e.store_name, e.updated_at, e.created_at, x.amount
   FROM (SELECT n.entry_id, SUM(n.amount) AS amount FROM ${COUNTED_SQL} n WHERE n.kind IN (SELECT value FROM json_each(?)) GROUP BY n.entry_id) x
   JOIN entries e ON e.id = x.entry_id
   WHERE e.kind = 'expense' AND NOT EXISTS (SELECT 1 FROM extra_settlements s WHERE s.entry_id = e.id)
   ORDER BY e.occurred_on, e.id`,
  z.strictObject({ id: int, occurred_on: text, store_name: text, updated_at: text, created_at: text, amount: int }),
  (kinds: string[]) => [JSON.stringify(kinds)],
)
