// 繰り返し入力から支出を作る判定の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §1.17・表 Q

export type DueRecurringRow = {
  id: number
  name: string
  category_id: number
  amount: number
  payment_method: string
  day_of_month: number
  next_on: string
  updated_at: string
  created_by: number
  card_compatible: number
}

/** 止めていない登録のうち next_on が today 以前のもの(古い順) */
export async function dueRecurring(db: D1Database, today: string) {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.name, r.category_id, r.amount, r.payment_method, r.day_of_month, r.next_on, r.updated_at, r.created_by, p.card_compatible
       FROM recurring_expenses r JOIN payment_methods p ON p.code = r.payment_method
       WHERE r.ended_at IS NULL AND r.next_on <= ? ORDER BY r.next_on, r.id`,
    )
    .bind(today)
    .all<DueRecurringRow>()
  return results
}
