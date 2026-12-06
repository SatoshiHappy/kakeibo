// 運用だけの API の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md 表 ES
import { z } from 'zod'
import { int } from '../columns'
import { read } from '../run'

/** 特別費(種類の一覧の商品を持つ支出)を 1 件読む。精算済みなら settled = 1。特別費でなければ 0 行(表 ES の ES2) */
export const extraForSettlement = read(
  `SELECT e.id, EXISTS (SELECT 1 FROM extra_settlements s WHERE s.entry_id = e.id) AS settled
   FROM entries e
   WHERE e.id = ? AND e.kind = 'expense'
     AND EXISTS (SELECT 1 FROM items i JOIN item_categories c ON c.id = i.category_id WHERE i.entry_id = e.id AND c.kind IN (SELECT value FROM json_each(?)))`,
  z.strictObject({ id: int, settled: int }),
  (entryId: number, kinds: string[]) => [entryId, JSON.stringify(kinds)],
)
