// 負担額の履歴(contribution_amounts)。正本: docs/設計/データと照合.md §1.20・表 TD
import { z } from 'zod'
import { int, intOrNull, text } from './columns'
import { read, write } from './run'

/** 全部の人の負担額の履歴(人ごとに新しい月の順) */
export const contributionAmounts = read(
  'SELECT user_id, from_month, amount FROM contribution_amounts ORDER BY user_id, from_month DESC',
  z.strictObject({ user_id: int, from_month: text, amount: intOrNull }),
)

/** ある月から効く負担額を書く(同じ月の行は置き換える。null は「この月から対象でない」)。利用者が無ければ 0 行(表 TD の TD9・TD10) */
export const upsertContributionAmount = write(
  `INSERT INTO contribution_amounts (user_id, from_month, amount)
   SELECT id, ?, ? FROM users WHERE id = ?
   ON CONFLICT (user_id, from_month) DO UPDATE SET amount = excluded.amount`,
  (userId: number, fromMonth: string, amount: number | null) => [fromMonth, amount, userId],
)
