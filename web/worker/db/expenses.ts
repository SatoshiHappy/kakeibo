// 支出(expenses)。正本: docs/設計/データと照合.md §1.6・§2.2〜§2.4
import { z } from 'zod'
import { int, text, textOrNull } from './columns'
import { CHARGE_BY_KEY, chargeKeyBinds, type ChargeKey } from './parts'
import { read, write } from './run'

/** 送り直しの確かめ: その要求が作った支出と、作った時の版 */
export const expenseCreatedByRequest = read(
  'SELECT id, created_at FROM expenses WHERE client_request_id = ?',
  z.strictObject({ id: int, created_at: text }),
  (clientRequestId: string) => [clientRequestId],
)

/** 人の支出を入れる */
export const insertPersonExpense = write(
  `INSERT INTO expenses (origin, client_request_id, receipt_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
   VALUES ('person', ?, ?, ?, ?, ?, ?, ?, ?)`,
  (b: { clientRequestId: string; receiptId: number | null; spentOn: string; storeName: string; paymentMethod: string }, registeredBy: number, now: string) => [
    b.clientRequestId,
    b.receiptId,
    b.spentOn,
    b.storeName,
    b.paymentMethod,
    registeredBy,
    now,
    now,
  ],
)

/** 版(updated_at)を必ず進める式(時刻は秒までなので、同じ秒の 2 回目の直しは 1 秒足す。同じ版のまま後の直しが通らないように)。? に今の時刻を 2 回 */
const BUMP_VERSION = `CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%SZ', updated_at, '+1 second') END`

const claimRow = write(
  `UPDATE expenses SET spent_on = ?, store_name = ?, payment_method = ?, updated_at = ${BUMP_VERSION} WHERE id = ? AND updated_at = ?`,
  (id: number, body: { spentOn: string; storeName: string; paymentMethod: string; baseUpdatedAt: string }, now: string) => [
    body.spentOn,
    body.storeName,
    body.paymentMethod,
    now,
    now,
    id,
    body.baseUpdatedAt,
  ],
)
const refuseUnclaimed = write('UPDATE expenses SET updated_at = CASE WHEN changes() = 1 THEN updated_at END WHERE id = ?', (id: number) => [id])

/**
 * 直す batch の先頭の 2 文: 読んだ版(baseUpdatedAt)のときだけ支出の行を書き換えて版を進め、進めなかったら(読んだ後にほかの直しが入った)
 * 2 文目が updated_at を NULL にして NOT NULL で batch ごと断る(後の商品の消し・入れ直しも何も残らない)。changes() は同じ batch の直前の文の数
 */
export function claimVersion(id: number, body: { spentOn: string; storeName: string; paymentMethod: string; baseUpdatedAt: string }, now: string) {
  return [claimRow(id, body, now), refuseUnclaimed(id)] as const
}

/** 版だけを進める */
export const bumpVersion = write(`UPDATE expenses SET updated_at = ${BUMP_VERSION} WHERE id = ?`, (id: number, now: string) => [now, now, id])

/** 直す・消す前の確かめ(出所・日付・版・自然な鍵) */
export const expenseForEdit = read(
  'SELECT origin, spent_on, updated_at, client_request_id FROM expenses WHERE id = ?',
  z.strictObject({ origin: text, spent_on: text, updated_at: text, client_request_id: text }),
  (id: number) => [id],
)

export const deleteExpense = write('DELETE FROM expenses WHERE id = ?', (id: number) => [id])

/** 人の支出 1 件の id と日付(人の操作の前の確かめ) */
export const personExpense = read(
  "SELECT id, spent_on FROM expenses WHERE id = ? AND origin = 'person'",
  z.strictObject({ id: int, spent_on: text }),
  (id: number) => [id],
)

/** まとめる(§2.4): どの明細データからも指されなくなった未登録の支出を消す */
export const deleteOrphanStatementExpense = write(
  "DELETE FROM expenses WHERE id = ? AND origin = 'statement_purchase' AND NOT EXISTS (SELECT 1 FROM card_charges WHERE expense_id = ?)",
  (id: number) => [id, id],
)

/** 明細データ r(紐づいていないときだけ)から未登録の支出を鍵 key で作る */
export const insertStatementExpense = write(
  `INSERT INTO expenses (origin, client_request_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
   SELECT 'statement_purchase', ?, c.used_on, c.merchant, 'rakuten_card', si.imported_by, ?, ?
   FROM card_charges c JOIN statement_imports si ON si.id = c.import_id
   WHERE c.id = ${CHARGE_BY_KEY} AND c.expense_id IS NULL`,
  (key: string, r: ChargeKey, now: string) => [key, now, now, ...chargeKeyBinds(r)],
)

/**
 * この batch で作った未登録の支出(鍵 keys)のうち、どの明細データからも指されないものを消す(他の人が先に同じ明細データを紐づけたとき)。
 * 鍵は json_each で 1 つの値として渡す(D1 は 1 つの文に束ねる値が 100 まで。作る件数に上限が無く、金融機関の明細の取り込みでは 100 件を超えうる)
 */
export const deleteUnlinkedCreated = write(
  `DELETE FROM expenses WHERE client_request_id IN (SELECT value FROM json_each(?))
   AND NOT EXISTS (SELECT 1 FROM card_charges WHERE expense_id = expenses.id)`,
  (keys: string[]) => [JSON.stringify(keys)],
)

/** 手数料の支出(鍵 feeKey)を、明細データ r を指して入れる */
export const insertFeeExpense = write(
  `INSERT INTO expenses (origin, client_request_id, fee_charge_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
   VALUES ('statement_fee', ?, ${CHARGE_BY_KEY}, ?, ?, 'rakuten_card', ?, ?, ?)`,
  (feeKey: string, r: ChargeKey, spentOn: string, registeredBy: number, now: string) => [feeKey, ...chargeKeyBinds(r), spentOn, r.merchant, registeredBy, now, now],
)

/** 繰り返し入力から支出を作る。直前の文(同じ batch)が 1 行を変えたときだけ client_request_id が入り、変えていなければ NULL で batch ごと断る */
export const insertRecurringExpense = write(
  `INSERT INTO expenses (origin, client_request_id, receipt_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at, recurring_id)
   SELECT 'person', CASE WHEN changes() = 1 THEN ? END, NULL, ?, ?, ?, ?, ?, ?, ?`,
  (key: string, r: { spentOn: string; name: string; paymentMethod: string; createdBy: number; recurringId: number }, at: string) => [
    key,
    r.spentOn,
    r.name,
    r.paymentMethod,
    r.createdBy,
    at,
    at,
    r.recurringId,
  ],
)

/** いちばん古い支出の日(無ければ d = null) */
export const firstSpentOn = read('SELECT MIN(spent_on) AS d FROM expenses', z.strictObject({ d: textOrNull }))
