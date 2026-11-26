// 消した・直した支出の前の内容(entry_history)。正本: docs/設計/データと照合.md §1.21・表 EH
import { z } from 'zod'
import { ORPHAN_UNREGISTERED_SQL } from './parts'
import { write } from './run'

/** 前の内容を残す操作(参照テーブル entry_history_actions と同じ値 = test/reference-codes.test.ts) */
export const historyAction = z.enum(['delete', 'update', 'set_item_category'])
/** 入口(参照テーブル entry_history_vias と同じ値)。system = 自動の突き合わせ(した人を持たない) */
export const historyVia = z.enum(['screen', 'mcp', 'system'])
export type HistoryAction = z.infer<typeof historyAction>
export type HistoryVia = z.infer<typeof historyVia>
/** した人と入口。自動の突き合わせだけが人を持たない(テーブルの CHECK と同じ) */
export type HistoryBy = { via: 'screen' | 'mcp'; doneBy: number } | { via: 'system'; doneBy: null }

/**
 * 支出(entries の今の行)の内容の JSON: entries の支出の列・商品・調整・紐づいていた明細データの id。戻すときに同じ API の体に写せる名前にする。
 * 商品は position を持つ(配列の順は保証しない。戻すときは position の順に並べる)。副問い合わせの JSON は json() で包む(包まないと文字として入る)
 */
const SNAPSHOT_SQL = `json_object(
  'id', entries.id, 'origin', entries.origin, 'clientRequestId', entries.client_request_id, 'receiptId', entries.receipt_id, 'feeRowId', entries.fee_row_id,
  'occurredOn', entries.occurred_on, 'storeName', entries.store_name, 'paymentMethod', entries.payment_method, 'fromAssetId', entries.from_asset_id,
  'registeredBy', entries.registered_by, 'recurringId', entries.recurring_id, 'createdAt', entries.created_at, 'updatedAt', entries.updated_at,
  'items', json((SELECT json_group_array(json_object(
      'position', i.position, 'name', i.name, 'itemCategoryId', i.category_id, 'taxRate', i.tax_rate,
      'baseAmount', i.base_amount, 'amount', i.amount, 'stockItemId', i.stock_item_id, 'stockQuantity', i.stock_quantity))
    FROM items i WHERE i.entry_id = entries.id)),
  'adjustments', json((SELECT json_group_array(json_object('kind', a.kind, 'amount', a.amount, 'taxRate', a.tax_rate))
    FROM entry_adjustments a WHERE a.entry_id = entries.id)),
  'statementRowIds', json((SELECT json_group_array(sr.id) FROM statement_rows sr WHERE sr.entry_id = entries.id)))`

/**
 * 表 EH の EH1〜EH8: 人の操作で支出を消す・直す前に、支出が読んだバージョン(baseUpdatedAt)のままなら今の内容を 1 行残す。書く batch の先頭に置く
 * (続く書く文が断られれば batch ごと戻る。書く時に支出が無い・バージョンが違えば 0 行)
 */
export const insertHistory = write(
  `INSERT INTO entry_history (entry_id, action, via, done_by, done_at, snapshot)
   SELECT entries.id, ?, ?, ?, ?, ${SNAPSHOT_SQL} FROM entries WHERE entries.id = ? AND entries.kind = 'expense' AND entries.updated_at = ?`,
  (id: number, baseUpdatedAt: string, action: HistoryAction, by: HistoryBy, doneAt: string) => [action, by.via, by.doneBy, doneAt, id, baseUpdatedAt],
)

/**
 * 表 EH の EH9・EH10: まとめる(§2.4)で未登録の支出を消す前に、消す文と同じ条件で今の内容を残す。消す文(deleteOrphanUnregisteredExpense)の直前に置く
 * (明細データは同じ batch の前の文で人の支出に移っているので、statementRowIds は空になる)
 */
export const insertOrphanHistory = write(
  `INSERT INTO entry_history (entry_id, action, via, done_by, done_at, snapshot)
   SELECT entries.id, 'delete', ?, ?, ?, ${SNAPSHOT_SQL} FROM entries WHERE ${ORPHAN_UNREGISTERED_SQL}`,
  (id: number, by: HistoryBy, doneAt: string) => [by.via, by.doneBy, doneAt, id, id],
)
