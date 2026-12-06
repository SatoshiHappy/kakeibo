// 特別費の精算済み(extra_settlements)。正本: docs/設計/データと照合.md §1.25・表 TS
import { ENTRY_BY_KEY } from './parts'
import { write } from './run'

/**
 * まとめる(§2.4)で未登録の支出 fromEntryId が人の支出(client_request_id = toKey。同じ tx で作る支出も引けるよう自然な鍵で指す)に置き換わるとき、
 * 精算済みの印を移す(消す文の前に置く)。印が無ければ 0 行。置き換え先に既に印があれば、そちらを残す
 */
export const carrySettlement = write(
  `INSERT OR IGNORE INTO extra_settlements (entry_id, settled_on, created_at)
   SELECT ${ENTRY_BY_KEY}, settled_on, created_at FROM extra_settlements WHERE entry_id = ?`,
  (toKey: string, fromEntryId: number) => [toKey, fromEntryId],
)

/** 精算済みの印を付ける(運用だけの API。表 ES の ES4) */
export const insertSettlement = write(
  'INSERT INTO extra_settlements (entry_id, settled_on, created_at) VALUES (?, ?, ?)',
  (entryId: number, settledOn: string, now: string) => [entryId, settledOn, now],
)
