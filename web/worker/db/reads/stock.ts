// 在庫の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §2.5
import { QUANTITY_SQL } from '../parts'

/** すべての品物と数(id の順)。batch に入れる */
export function stockWithQuantityStmt(db: D1Database) {
  return db.prepare(
    `SELECT s.id, s.name, s.notify_days, s.retired_at, s.alerted_at, ${QUANTITY_SQL} AS quantity
     FROM stock_items s ORDER BY s.id`,
  )
}
