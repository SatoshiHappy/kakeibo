// 固定費入力から支出を作る判定の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.17・表 Q
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { read } from '../run'
import { BURDEN_CODES } from '../../../shared/burdens'

const dueRow = z.strictObject({
  id: int,
  name: text,
  category_id: int,
  /** 作る商品の負担と自費の人(表 BD) */
  burden: z.enum(BURDEN_CODES),
  burden_user_id: intOrNull,
  amount: int,
  payment_method: text,
  from_asset_id: intOrNull,
  day_of_month: int,
  next_on: text,
  updated_at: text,
  created_by: int,
  card_compatible: int,
})
export type DueRecurringRow = z.output<typeof dueRow>

/** 止めていない支出の登録のうち next_on が today 以前のもの(古い順。収入・資金移動の固定費入力は、それを作る処理と一緒に足す) */
export const dueRecurring = read(
  `SELECT r.id, r.name, r.category_id, r.burden, r.burden_user_id, r.amount, r.payment_method, r.from_asset_id, r.day_of_month, r.next_on, r.updated_at, r.created_by, p.card_compatible
   FROM recurring_entries r JOIN payment_methods p ON p.code = r.payment_method
   WHERE r.kind = 'expense' AND r.ended_at IS NULL AND r.next_on <= ? ORDER BY r.next_on, r.id`,
  dueRow,
  (today: string) => [today],
)
