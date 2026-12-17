// 固定費入力の登録(recurring_entries)。正本: docs/設計/データと照合.md §1.17・表 Q
import { z } from 'zod'
import { int, intOrNull, text, textOrNull } from './columns'
import { BUMP_VERSION_SQL } from './parts'
import { read, write } from './run'
import { BURDEN_CODES, type BurdenCode } from '../../shared/burdens'

/** 止めていない支出の登録の一覧(今の画面が扱うのは支出の固定費入力だけ) */
export const activeRecurring = read(
  `SELECT id, name, category_id, burden, burden_user_id, amount, payment_method, from_asset_id, day_of_month, next_on, updated_at
   FROM recurring_entries WHERE kind = 'expense' AND ended_at IS NULL ORDER BY day_of_month, id`,
  z.strictObject({ id: int, name: text, category_id: int, burden: z.enum(BURDEN_CODES), burden_user_id: intOrNull, amount: int, payment_method: text, from_asset_id: intOrNull, day_of_month: int, next_on: text, updated_at: text }),
)

export const recurringIdByRequest = read('SELECT id FROM recurring_entries WHERE client_request_id = ?', z.strictObject({ id: int }), (clientRequestId: string) => [
  clientRequestId,
])

type RecurringContent = { name: string; itemCategoryId: number; burden: BurdenCode; burdenUserId: number | null; amount: number; paymentMethod: string; fromAssetId: number | null; dayOfMonth: number }

/** 支出の固定費入力を登録する */
export const insertRecurring = write(
  `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, burden, burden_user_id, amount, payment_method, from_asset_id, day_of_month, next_on, created_by, created_at, updated_at)
   VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (b: { clientRequestId: string } & RecurringContent, nextOn: string, createdBy: number, now: string) => [
    b.clientRequestId,
    b.name,
    b.itemCategoryId,
    b.burden,
    b.burdenUserId,
    b.amount,
    b.paymentMethod,
    b.fromAssetId,
    b.dayOfMonth,
    nextOn,
    createdBy,
    now,
    now,
  ],
)

export const recurringState = read(
  'SELECT ended_at, next_on, payment_method, from_asset_id, updated_at FROM recurring_entries WHERE id = ?',
  z.strictObject({ ended_at: textOrNull, next_on: text, payment_method: textOrNull, from_asset_id: intOrNull, updated_at: text }),
  (id: number) => [id],
)

/** 止めていない登録の今の版(毎日の判定が、作った tx の中で進めた版を読む) */
export const recurringVersion = read('SELECT updated_at FROM recurring_entries WHERE id = ?', z.strictObject({ updated_at: text }), (id: number) => [id])

/** 登録を直して版を進める(止めていないこと・読んだ版 = 表 VR の VR13・VR14 は、同じ tx の中で口が読んで確かめる) */
export const updateRecurring = write(
  `UPDATE recurring_entries SET name = ?, category_id = ?, burden = ?, burden_user_id = ?, amount = ?, payment_method = ?, from_asset_id = ?, day_of_month = ?, next_on = ?, updated_at = ${BUMP_VERSION_SQL}
   WHERE id = ?`,
  (id: number, b: RecurringContent & { nextOn: string }, now: string) => [
    b.name,
    b.itemCategoryId,
    b.burden,
    b.burdenUserId,
    b.amount,
    b.paymentMethod,
    b.fromAssetId,
    b.dayOfMonth,
    b.nextOn,
    now,
    now,
    id,
  ],
)

/** 止める(行は消さない) */
export const endRecurring = write(`UPDATE recurring_entries SET ended_at = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ? AND ended_at IS NULL`, (id: number, now: string) => [
  now,
  now,
  now,
  id,
])

/** next_on を進めて版を進める(読んだ時の next_on・updated_at のままで止めていないかは、同じ tx の中で毎日の判定が読んで確かめる) */
export const claimNext = write(`UPDATE recurring_entries SET next_on = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ?`, (id: number, next: string, at: string) => [
  next,
  at,
  at,
  id,
])
