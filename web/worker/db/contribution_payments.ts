// 振込の記録(contribution_payments)。正本: docs/設計/データと照合.md §1.19・表 TR・表 TD
import { z } from 'zod'
import { int, text } from './columns'
import { ADVANCE_OWNER_SQL, AMOUNT_SQL } from './parts'
import { read, write } from './run'

/** 全部の人の振込の記録(人ごとに新しい月の順) */
export const contributionPayments = read(
  'SELECT user_id, month, due, paid, advances_total, extras_total, created_at FROM contribution_payments ORDER BY user_id, month DESC',
  z.strictObject({ user_id: int, month: text, due: int, paid: int, advances_total: int, extras_total: int, created_at: text }),
)

/**
 * 記録する(表 TD の 4)。読んだときの最後の月(lastMonth。記録が無ければ '')のままのときだけ入れる(ほかの端末が先に記録・取り消しをしたら 0 行)。
 * due は口が計算したその月に効く負担額(§1.20)。advances_total は今の立て替えの和を同じ文で写す。
 * extras_total は口が読んで計算したその人の上乗せの和(表 TX は負担額の比の計算なので JS で出す。読んだ後に入れた特別費は次の振込に出る)
 */
export const insertContributionPayment = write(
  `INSERT INTO contribution_payments (user_id, month, due, paid, advances_total, extras_total, registered_by, created_at)
   SELECT ?, ?, ?, ?,
          (SELECT COALESCE(SUM(${AMOUNT_SQL}), 0) FROM entries e WHERE e.kind = 'expense' AND ${ADVANCE_OWNER_SQL} = ?),
          ?, ?, ?
   WHERE COALESCE((SELECT MAX(month) FROM contribution_payments WHERE user_id = ?), '') = ?`,
  (userId: number, month: string, due: number, paid: number, extrasTotal: number, lastMonth: string, registeredBy: number, now: string) => [
    userId,
    month,
    due,
    paid,
    userId,
    extrasTotal,
    registeredBy,
    now,
    userId,
    lastMonth,
  ],
)

/** その人の最後の月の、画面が見た版(createdAt)の記録だけを消す(表 TD の 7。違えば 0 行) */
export const deleteLatestContributionPayment = write(
  `DELETE FROM contribution_payments WHERE user_id = ? AND month = ? AND created_at = ?
   AND month = (SELECT MAX(month) FROM contribution_payments WHERE user_id = ?)`,
  (userId: number, month: string, createdAt: string) => [userId, month, createdAt, userId],
)

/** 同じ月の振込の記録が先に入った */
export const isDuplicateContributionPayment = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: contribution_payments')
