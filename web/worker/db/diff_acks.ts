// 金額不一致を「このまま」にした記録(diff_acks)。正本: docs/設計/データと照合.md 表 A-3
import { DIFF_SQL } from './parts'
import { write } from './run'

/** 今の差が seen のときだけ、その差を覚える(書いた行が 0 = 読んだ後に差が変わった) */
export const upsertDiffAck = write(
  `INSERT INTO diff_acks (expense_id, accepted_diff, acked_by, acked_at)
   SELECT e.id, ${DIFF_SQL}, ?, ? FROM expenses e WHERE e.id = ? AND ${DIFF_SQL} = ?
   ON CONFLICT (expense_id) DO UPDATE SET accepted_diff = excluded.accepted_diff, acked_by = excluded.acked_by, acked_at = excluded.acked_at`,
  (expenseId: number, seen: number, ackedBy: number, at: string) => [ackedBy, at, expenseId, seen],
)
