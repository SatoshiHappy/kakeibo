// 繰り返し入力の登録(recurring_expenses)。正本: docs/設計/データと照合.md §1.17・表 Q
import { z } from 'zod'
import { int, text, textOrNull } from './columns'
import { read, write } from './run'

/** 止めていない登録の一覧 */
export const activeRecurring = read(
  `SELECT id, name, category_id, amount, payment_method, day_of_month, next_on
   FROM recurring_expenses WHERE ended_at IS NULL ORDER BY day_of_month, id`,
  z.strictObject({ id: int, name: text, category_id: int, amount: int, payment_method: text, day_of_month: int, next_on: text }),
)

export const recurringIdByRequest = read('SELECT id FROM recurring_expenses WHERE client_request_id = ?', z.strictObject({ id: int }), (clientRequestId: string) => [
  clientRequestId,
])

export const insertRecurring = write(
  `INSERT INTO recurring_expenses (client_request_id, name, category_id, amount, payment_method, day_of_month, next_on, created_by, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (
    b: { clientRequestId: string; name: string; categoryId: number; amount: number; paymentMethod: string; dayOfMonth: number },
    nextOn: string,
    createdBy: number,
    now: string,
  ) => [b.clientRequestId, b.name, b.categoryId, b.amount, b.paymentMethod, b.dayOfMonth, nextOn, createdBy, now, now],
)

export const recurringState = read(
  'SELECT ended_at, next_on FROM recurring_expenses WHERE id = ?',
  z.strictObject({ ended_at: textOrNull, next_on: text }),
  (id: number) => [id],
)

/** 止めていない登録を直す。nextOn が null なら next_on は書かない */
export const updateRecurring = write(
  `UPDATE recurring_expenses SET name = ?, category_id = ?, amount = ?, payment_method = ?, day_of_month = ?, next_on = COALESCE(?, next_on), updated_at = ?
   WHERE id = ? AND ended_at IS NULL`,
  (id: number, b: { name: string; categoryId: number; amount: number; paymentMethod: string; dayOfMonth: number }, nextOn: string | null, now: string) => [
    b.name,
    b.categoryId,
    b.amount,
    b.paymentMethod,
    b.dayOfMonth,
    nextOn,
    now,
    id,
  ],
)

/** 止める(行は消さない) */
export const endRecurring = write('UPDATE recurring_expenses SET ended_at = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL', (id: number, now: string) => [
  now,
  now,
  id,
])

/** claimNext の直後に置き、進めていなければ(読んだ後に直された・止められた・ほかの判定が進めた)updated_at を NULL にして batch ごと断る */
export const refuseUnclaimedNext = write('UPDATE recurring_expenses SET updated_at = CASE WHEN changes() = 1 THEN updated_at END WHERE id = ?', (id: number) => [id])

/** refuseUnclaimedNext が batch を断った誤りか(繰り返し入力の行は消さず止めるだけなので、行はいつもある) */
export const isRefusedNext = (e: unknown) => e instanceof Error && e.message.includes('NOT NULL constraint failed: recurring_expenses.updated_at')

/** 読んだ時の next_on・updated_at で止めていないときだけ next_on を進める */
export const claimNext = write(
  'UPDATE recurring_expenses SET next_on = ?, updated_at = ? WHERE id = ? AND next_on = ? AND updated_at = ? AND ended_at IS NULL',
  (id: number, cur: { on: string; updatedAt: string }, next: string, at: string) => [next, at, id, cur.on, cur.updatedAt],
)
