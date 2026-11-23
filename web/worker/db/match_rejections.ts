// 「別の買い物」の組(match_rejections)。正本: docs/設計/データと照合.md §1.10・§2.2
import { z } from 'zod'
import { int } from './columns'
import { read, write } from './run'

/** 全部の組(要確認) */
export const allRejections = read('SELECT statement_row_id, entry_id FROM match_rejections', z.strictObject({ statement_row_id: int, entry_id: int }))

/** 組を入れる(あれば何もしない) */
export const insertRejection = write(
  `INSERT INTO match_rejections (statement_row_id, entry_id, rejected_by, rejected_at) VALUES (?, ?, ?, ?)
   ON CONFLICT (statement_row_id, entry_id) DO NOTHING`,
  (statementRowId: number, expenseId: number, rejectedBy: number, at: string) => [statementRowId, expenseId, rejectedBy, at],
)

export const rejectedExpensesOf = read('SELECT entry_id FROM match_rejections WHERE statement_row_id = ?', z.strictObject({ entry_id: int }), (statementRowId: number) => [
  statementRowId,
])
