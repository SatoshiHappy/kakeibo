// 明細未検出の確認(no_statement_acks)。正本: docs/設計/データと照合.md 表 A-2
import { write } from './run'

/** 確認済みにする文が、支出が無い・人の支出でない(外部キー = entries(id, origin) の人の行)で断られた誤りか */
export const isAckWithoutPersonExpense = (e: unknown) => e instanceof Error && e.message.includes('FOREIGN KEY constraint failed')

/** 確認済みにする(あれば何もしない)。支出が無ければ外部キーで投げる */
export const insertNoStatementAck = write(
  `INSERT INTO no_statement_acks (entry_id, acked_by, acked_at) VALUES (?, ?, ?) ON CONFLICT (entry_id) DO NOTHING`,
  (expenseId: number, ackedBy: number, at: string) => [expenseId, ackedBy, at],
)
