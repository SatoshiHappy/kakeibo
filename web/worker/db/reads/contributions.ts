// 振込の画面の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 TR
import { z } from 'zod'
import { int, text } from '../columns'
import { AMOUNT_SQL } from '../parts'
import { read } from '../run'

/** 立て替え = 出る資産が人の財布の支出(全部の期間。名義の人・買った日の順)。updated_at = 入れた・直した時刻(表 TR の境) */
export const advances = read(
  `SELECT a.owner_id, e.id, e.occurred_on, e.store_name, e.updated_at, ${AMOUNT_SQL} AS amount
   FROM entries e JOIN assets a ON a.id = e.from_asset_id
   WHERE e.kind = 'expense' AND a.kind = 'wallet' AND a.owner_id IS NOT NULL
   ORDER BY a.owner_id, e.occurred_on, e.id`,
  z.strictObject({ owner_id: int, id: int, occurred_on: text, store_name: text, updated_at: text, amount: int }),
)
