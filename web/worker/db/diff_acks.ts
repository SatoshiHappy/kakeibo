// 金額不一致を「このまま」にした記録(diff_acks)。正本: docs/設計/データと照合.md 表 A-3
import { DIFF_SQL } from './parts'

/** 今の差が seen のときだけ、その差を覚える。書いた行の数を返す(0 = 読んだ後に差が変わった) */
export async function upsertDiffAck(db: D1Database, expenseId: number, seen: number, ackedBy: number, at: string) {
  const res = await db
    .prepare(
      `INSERT INTO diff_acks (expense_id, accepted_diff, acked_by, acked_at)
       SELECT e.id, ${DIFF_SQL}, ?, ? FROM expenses e WHERE e.id = ? AND ${DIFF_SQL} = ?
       ON CONFLICT (expense_id) DO UPDATE SET accepted_diff = excluded.accepted_diff, acked_by = excluded.acked_by, acked_at = excluded.acked_at`,
    )
    .bind(ackedBy, at, expenseId, seen)
    .run()
  return res.meta.changes
}
