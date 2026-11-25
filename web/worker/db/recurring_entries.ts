// 繰り返し入力の登録(recurring_entries)。正本: docs/設計/データと照合.md §1.17・表 Q
import { z } from 'zod'
import { int, intOrNull, text, textOrNull } from './columns'
import { BUMP_VERSION_SQL } from './parts'
import { read, write } from './run'

/** 止めていない支出の登録の一覧(今の画面が扱うのは支出の繰り返し入力だけ) */
export const activeRecurring = read(
  `SELECT id, name, category_id, amount, payment_method, from_asset_id, day_of_month, next_on, updated_at
   FROM recurring_entries WHERE kind = 'expense' AND ended_at IS NULL ORDER BY day_of_month, id`,
  z.strictObject({ id: int, name: text, category_id: int, amount: int, payment_method: text, from_asset_id: intOrNull, day_of_month: int, next_on: text, updated_at: text }),
)

export const recurringIdByRequest = read('SELECT id FROM recurring_entries WHERE client_request_id = ?', z.strictObject({ id: int }), (clientRequestId: string) => [
  clientRequestId,
])

/** 登録の batch が、同じ要求の ID の登録がもうあって断られた誤りか(送り直し) */
export const isDuplicateRecurringRequest = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: recurring_entries.client_request_id')

type RecurringContent = { name: string; itemCategoryId: number; amount: number; paymentMethod: string; fromAssetId: number | null; dayOfMonth: number }

/** 支出の繰り返し入力を登録する */
export const insertRecurring = write(
  `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, from_asset_id, day_of_month, next_on, created_by, created_at, updated_at)
   VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (b: { clientRequestId: string } & RecurringContent, nextOn: string, createdBy: number, now: string) => [
    b.clientRequestId,
    b.name,
    b.itemCategoryId,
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

/** 止めていない登録 1 つ(直す口の読み直しの規則 = 止められていたら無いのと同じ) */
export const activeRecurringState = read('SELECT id FROM recurring_entries WHERE id = ? AND ended_at IS NULL', z.strictObject({ id: int }), (id: number) => [id])

/** 止めていない登録の今の版(毎日の判定が、作った batch の中で進めた版を読む) */
export const recurringVersion = read('SELECT updated_at FROM recurring_entries WHERE id = ?', z.strictObject({ updated_at: text }), (id: number) => [id])

/** 止めていない登録を、読んだ版(baseUpdatedAt)のときだけ直して版を進める(全体を置き換える直し = データと照合の表 VR の VR14〜VR16) */
export const updateRecurring = write(
  `UPDATE recurring_entries SET name = ?, category_id = ?, amount = ?, payment_method = ?, from_asset_id = ?, day_of_month = ?, next_on = ?, updated_at = ${BUMP_VERSION_SQL}
   WHERE id = ? AND ended_at IS NULL AND updated_at = ?`,
  (id: number, b: RecurringContent & { nextOn: string; baseUpdatedAt: string }, now: string) => [
    b.name,
    b.itemCategoryId,
    b.amount,
    b.paymentMethod,
    b.fromAssetId,
    b.dayOfMonth,
    b.nextOn,
    now,
    now,
    id,
    b.baseUpdatedAt,
  ],
)

/** 止める(行は消さない) */
export const endRecurring = write(`UPDATE recurring_entries SET ended_at = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ? AND ended_at IS NULL`, (id: number, now: string) => [
  now,
  now,
  now,
  id,
])

/** claimNext の直後に置き、進めていなければ(読んだ後に直された・止められた・ほかの判定が進めた)updated_at を NULL にして batch ごと断る */
export const refuseUnclaimedNext = write('UPDATE recurring_entries SET updated_at = CASE WHEN changes() = 1 THEN updated_at END WHERE id = ?', (id: number) => [id])

/** refuseUnclaimedNext が batch を断った誤りか(繰り返し入力の行は消さず止めるだけなので、行はいつもある) */
export const isRefusedNext = (e: unknown) => e instanceof Error && e.message.includes('NOT NULL constraint failed: recurring_entries.updated_at')

/** 読んだ時の next_on・updated_at で止めていないときだけ next_on を進める */
export const claimNext = write(
  `UPDATE recurring_entries SET next_on = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ? AND next_on = ? AND updated_at = ? AND ended_at IS NULL`,
  (id: number, cur: { on: string; updatedAt: string }, next: string, at: string) => [next, at, at, id, cur.on, cur.updatedAt],
)
