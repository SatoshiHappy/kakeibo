// 金額不一致を「このまま」にした記録(diff_acks)。正本: docs/設計/データと照合.md 表 A-3
import { write } from './run'

/** その差 seen を覚える(今の差が seen か = 表 A-3 は、同じ tx の中で口が読んで確かめる) */
export const upsertDiffAck = write(
  `INSERT INTO diff_acks (entry_id, accepted_diff, acked_by, acked_at) VALUES (?, ?, ?, ?)
   ON CONFLICT (entry_id) DO UPDATE SET accepted_diff = excluded.accepted_diff, acked_by = excluded.acked_by, acked_at = excluded.acked_at`,
  (expenseId: number, seen: number, ackedBy: number, at: string) => [expenseId, seen, ackedBy, at],
)
