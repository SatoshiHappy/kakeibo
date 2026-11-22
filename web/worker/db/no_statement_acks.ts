// 明細未検出の確認(no_statement_acks)。正本: docs/設計/データと照合.md 表 A-2
import { write } from './run'

/** 確認済みにする(あれば何もしない)。支出が無ければ外部キーで投げる */
export const insertNoStatementAck = write(
  `INSERT INTO no_statement_acks (expense_id, acked_by, acked_at) VALUES (?, ?, ?) ON CONFLICT (expense_id) DO NOTHING`,
  (expenseId: number, ackedBy: number, at: string) => [expenseId, ackedBy, at],
)
