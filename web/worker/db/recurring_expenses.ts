// 繰り返し入力の登録(recurring_expenses)。正本: docs/設計/データと照合.md §1.17・表 Q

export type RecurringRow = {
  id: number
  name: string
  category_id: number
  amount: number
  payment_method: string
  day_of_month: number
  next_on: string
}

/** 止めていない登録の一覧。batch に入れる */
export function activeRecurringStmt(db: D1Database) {
  return db.prepare(
    `SELECT id, name, category_id, amount, payment_method, day_of_month, next_on
     FROM recurring_expenses WHERE ended_at IS NULL ORDER BY day_of_month, id`,
  )
}

export async function recurringIdByRequest(db: D1Database, clientRequestId: string) {
  return db.prepare('SELECT id FROM recurring_expenses WHERE client_request_id = ?').bind(clientRequestId).first<{ id: number }>()
}

export async function insertRecurring(
  db: D1Database,
  b: { clientRequestId: string; name: string; categoryId: number; amount: number; paymentMethod: string; dayOfMonth: number },
  nextOn: string,
  createdBy: number,
  now: string,
) {
  await db
    .prepare(
      `INSERT INTO recurring_expenses (client_request_id, name, category_id, amount, payment_method, day_of_month, next_on, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(b.clientRequestId, b.name, b.categoryId, b.amount, b.paymentMethod, b.dayOfMonth, nextOn, createdBy, now, now)
    .run()
}

export async function recurringState(db: D1Database, id: number) {
  return db.prepare('SELECT ended_at, next_on FROM recurring_expenses WHERE id = ?').bind(id).first<{ ended_at: string | null; next_on: string }>()
}

/** 止めていない登録を直す。nextOn が null なら next_on は書かない。変えた行の数を返す */
export async function updateRecurring(
  db: D1Database,
  id: number,
  b: { name: string; categoryId: number; amount: number; paymentMethod: string; dayOfMonth: number },
  nextOn: string | null,
  now: string,
) {
  const res = await db
    .prepare(
      `UPDATE recurring_expenses SET name = ?, category_id = ?, amount = ?, payment_method = ?, day_of_month = ?, next_on = COALESCE(?, next_on), updated_at = ?
       WHERE id = ? AND ended_at IS NULL`,
    )
    .bind(b.name, b.categoryId, b.amount, b.paymentMethod, b.dayOfMonth, nextOn, now, id)
    .run()
  return res.meta.changes
}

/** 止める(行は消さない)。変えた行の数を返す */
export async function endRecurring(db: D1Database, id: number, now: string) {
  const res = await db.prepare('UPDATE recurring_expenses SET ended_at = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL').bind(now, now, id).run()
  return res.meta.changes
}

/** 読んだ時の next_on・updated_at で止めていないときだけ next_on を進める。batch に入れる(UNIQUE のときは単独でも流す) */
export function claimNextStmt(db: D1Database, id: number, cur: { on: string; updatedAt: string }, next: string, at: string) {
  return db
    .prepare('UPDATE recurring_expenses SET next_on = ?, updated_at = ? WHERE id = ? AND next_on = ? AND updated_at = ? AND ended_at IS NULL')
    .bind(next, at, id, cur.on, cur.updatedAt)
}
