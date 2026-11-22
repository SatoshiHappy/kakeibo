// 在庫の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §2.5
import { z } from 'zod'
import { int, text, textOrNull } from '../columns'
import { QUANTITY_SQL } from '../parts'
import { read } from '../run'

/** すべての品物と数(id の順) */
export const stockWithQuantity = read(
  `SELECT s.id, s.name, s.notify_days, s.retired_at, s.alerted_at, ${QUANTITY_SQL} AS quantity
   FROM stock_items s ORDER BY s.id`,
  z.strictObject({ id: int, name: text, notify_days: int, retired_at: textOrNull, alerted_at: textOrNull, quantity: int }),
)
