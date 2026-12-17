// 振込の記録(contribution_payments)。正本: docs/設計/データと照合.md §1.19・表 TR・表 TD
import { z } from 'zod'
import { int, text } from './columns'
import { ADVANCE_OWNER_SQL, AMOUNT_SQL } from './parts'
import { read, write } from './run'

/** 全部の人の振込の記録(人ごとに新しい月の順) */
export const contributionPayments = read(
  'SELECT user_id, month, due, paid, advances_total, extras_total, personal_total, created_at FROM contribution_payments ORDER BY user_id, month DESC',
  z.strictObject({ user_id: int, month: text, due: int, paid: int, advances_total: int, extras_total: int, personal_total: int, created_at: text }),
)

/**
 * 記録する(表 TD の 4)。次の月か(TD3)は、同じ tx の中で口が読んで確かめる。
 * due は口が計算したその月に効く負担額(§1.20)。advances_total は今の立て替えの和を同じ文で写す。
 * extras_total は口が読んで計算したその人の上乗せの和(表 TX は負担額の比の計算なので JS で出す。読んだ後に入れた特別費は次の振込に出る)、personal_total はその中の自費の和
 */
export const insertContributionPayment = write(
  `INSERT INTO contribution_payments (user_id, month, due, paid, advances_total, extras_total, personal_total, registered_by, created_at)
   SELECT ?, ?, ?, ?,
          (SELECT COALESCE(SUM(${AMOUNT_SQL}), 0) FROM entries e WHERE e.kind = 'expense' AND ${ADVANCE_OWNER_SQL} = ?),
          ?, ?, ?, ?`,
  (userId: number, month: string, due: number, paid: number, totals: { extrasTotal: number; personalTotal: number }, registeredBy: number, now: string) => [
    userId,
    month,
    due,
    paid,
    userId,
    totals.extrasTotal,
    totals.personalTotal,
    registeredBy,
    now,
  ],
)

/** その人のその月の記録を消す(表 TD の 8。最後の月か・画面が見た版か = TD6・TD7 は、同じ tx の中で口が読んで確かめる) */
export const deleteContributionPayment = write('DELETE FROM contribution_payments WHERE user_id = ? AND month = ?', (userId: number, month: string) => [userId, month])
