// 支出(expenses)。正本: docs/設計/データと照合.md §1.6・§2.2〜§2.4
import type { Ref } from './ref'

/** batch の中で、同じ batch で入る支出を client_request_id で指す式 */
export const expenseByRequestRef = (clientRequestId: string): Ref => ({ sql: '(SELECT id FROM expenses WHERE client_request_id = ?)', binds: [clientRequestId] })

/** 送り直しの確かめ: その要求が作った支出と、作った時の版 */
export async function expenseCreatedByRequest(db: D1Database, clientRequestId: string) {
  return db.prepare('SELECT id, created_at FROM expenses WHERE client_request_id = ?').bind(clientRequestId).first<{ id: number; created_at: string }>()
}

export async function expenseIdByRequest(db: D1Database, clientRequestId: string) {
  return db.prepare('SELECT id FROM expenses WHERE client_request_id = ?').bind(clientRequestId).first<{ id: number }>()
}

/** 人の支出を入れる。batch に入れる */
export function insertPersonExpenseStmt(
  db: D1Database,
  b: { clientRequestId: string; receiptId: number | null; spentOn: string; storeName: string; paymentMethod: string },
  registeredBy: number,
  now: string,
) {
  return db
    .prepare(
      `INSERT INTO expenses (origin, client_request_id, receipt_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
       VALUES ('person', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(b.clientRequestId, b.receiptId, b.spentOn, b.storeName, b.paymentMethod, registeredBy, now, now)
}

/** 版(updated_at)を必ず進める式(時刻は秒までなので、同じ秒の 2 回目の直しは 1 秒足す。同じ版のまま後の直しが通らないように)。? に今の時刻を 2 回 */
const BUMP_VERSION = `CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%SZ', updated_at, '+1 second') END`

/**
 * 直す batch の先頭の 2 文: 読んだ版(baseUpdatedAt)のときだけ支出の行を書き換えて版を進め、進めなかったら(読んだ後にほかの直しが入った)
 * 2 文目が updated_at を NULL にして NOT NULL で batch ごと断る(後の商品の消し・入れ直しも何も残らない)。changes() は同じ batch の直前の文の数
 */
export function claimVersionStmts(db: D1Database, id: number, body: { spentOn: string; storeName: string; paymentMethod: string; baseUpdatedAt: string }, now: string) {
  return [
    db
      .prepare(`UPDATE expenses SET spent_on = ?, store_name = ?, payment_method = ?, updated_at = ${BUMP_VERSION} WHERE id = ? AND updated_at = ?`)
      .bind(body.spentOn, body.storeName, body.paymentMethod, now, now, id, body.baseUpdatedAt),
    db.prepare('UPDATE expenses SET updated_at = CASE WHEN changes() = 1 THEN updated_at END WHERE id = ?').bind(id),
  ]
}

/** 版だけを進める。batch に入れる */
export function bumpVersionStmt(db: D1Database, id: number, now: string) {
  return db.prepare(`UPDATE expenses SET updated_at = ${BUMP_VERSION} WHERE id = ?`).bind(now, now, id)
}

export async function expenseForEdit(db: D1Database, id: number) {
  return db.prepare('SELECT origin, spent_on, updated_at FROM expenses WHERE id = ?').bind(id).first<{ origin: string; spent_on: string; updated_at: string }>()
}

export async function expenseForDelete(db: D1Database, id: number) {
  return db.prepare('SELECT origin, spent_on FROM expenses WHERE id = ?').bind(id).first<{ origin: string; spent_on: string }>()
}

/** batch に入れる */
export function deleteExpenseStmt(db: D1Database, id: number) {
  return db.prepare('DELETE FROM expenses WHERE id = ?').bind(id)
}

/** 人の支出 1 件の id と日付(人の操作の前の確かめ) */
export async function personExpense(db: D1Database, id: number) {
  return db.prepare("SELECT id, spent_on FROM expenses WHERE id = ? AND origin = 'person'").bind(id).first<{ id: number; spent_on: string }>()
}

/** まとめる(§2.4): どの明細データからも指されなくなった未登録の支出を消す。batch に入れる */
export function deleteOrphanStatementExpenseStmt(db: D1Database, id: number) {
  return db.prepare("DELETE FROM expenses WHERE id = ? AND origin = 'statement_purchase' AND NOT EXISTS (SELECT 1 FROM card_charges WHERE expense_id = ?)").bind(id, id)
}

/** 明細データ r(紐づいていないときだけ)から未登録の支出を鍵 key で作る。batch に入れる */
export function insertStatementExpenseStmt(db: D1Database, key: string, r: Ref, now: string) {
  return db
    .prepare(
      `INSERT INTO expenses (origin, client_request_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
       SELECT 'statement_purchase', ?, c.used_on, c.merchant, 'rakuten_card', si.imported_by, ?, ?
       FROM card_charges c JOIN statement_imports si ON si.id = c.import_id
       WHERE c.id = ${r.sql} AND c.expense_id IS NULL`,
    )
    .bind(key, now, now, ...r.binds)
}

/**
 * この batch で作った未登録の支出(鍵 keys)のうち、どの明細データからも指されないものを消す(他の人が先に同じ明細データを紐づけたとき)。
 * 鍵は json_each で 1 つの値として渡す(D1 は 1 つの文に束ねる値が 100 まで。作る件数に上限が無く、金融機関の明細の取り込みでは 100 件を超えうる)。batch に入れる
 */
export function deleteUnlinkedCreatedStmt(db: D1Database, keys: string[]) {
  return db
    .prepare(
      `DELETE FROM expenses WHERE client_request_id IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM card_charges WHERE expense_id = expenses.id)`,
    )
    .bind(JSON.stringify(keys))
}

/** 手数料の支出(鍵 feeKey)を、明細データ charge を指して入れる。batch に入れる */
export function insertFeeExpenseStmt(db: D1Database, feeKey: string, charge: Ref, spentOn: string, storeName: string, registeredBy: number, now: string) {
  return db
    .prepare(
      `INSERT INTO expenses (origin, client_request_id, fee_charge_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at)
       VALUES ('statement_fee', ?, ${charge.sql}, ?, ?, 'rakuten_card', ?, ?, ?)`,
    )
    .bind(feeKey, ...charge.binds, spentOn, storeName, registeredBy, now, now)
}

/**
 * 繰り返し入力から支出を作る。直前の文(同じ batch)が 1 行を変えたときだけ client_request_id が入り、変えていなければ NULL で batch ごと断る。batch に入れる
 */
export function insertRecurringExpenseStmt(
  db: D1Database,
  key: string,
  r: { spentOn: string; name: string; paymentMethod: string; createdBy: number; recurringId: number },
  at: string,
) {
  return db
    .prepare(
      `INSERT INTO expenses (origin, client_request_id, receipt_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at, recurring_id)
       SELECT 'person', CASE WHEN changes() = 1 THEN ? END, NULL, ?, ?, ?, ?, ?, ?, ?`,
    )
    .bind(key, r.spentOn, r.name, r.paymentMethod, r.createdBy, at, at, r.recurringId)
}

/** いちばん古い支出の日(無ければ d = null) */
export async function firstSpentOn(db: D1Database) {
  return db.prepare('SELECT MIN(spent_on) AS d FROM expenses').first<{ d: string | null }>()
}
