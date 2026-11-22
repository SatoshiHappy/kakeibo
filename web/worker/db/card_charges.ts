// 明細データ(card_charges)。正本: docs/設計/データと照合.md §1.9・§2.2〜§2.4・§3.0
import type { Ref } from './ref'

/** 明細データの自然な鍵 */
export type ChargeKey = { usedOn: string; merchant: string; cardUser: string; amountCell: string; ordinal: number }

/** batch の中で、同じ batch で入る明細データを自然な鍵で指す式 */
export function chargeRef(billingMonth: string, r: ChargeKey): Ref {
  return {
    sql: `(SELECT id FROM card_charges WHERE billing_month = ? AND used_on = ? AND merchant = ? AND card_user = ? AND amount_cell = ? AND ordinal = ?)`,
    binds: [billingMonth, r.usedOn, r.merchant, r.cardUser, r.amountCell, r.ordinal],
  }
}

/** 同じ利用日・店・利用者で額のある明細データがちょうど 1 つならそれ、無いか 2 つ以上なら NULL を指す式(手数料の元の明細データ。表 F) */
export function soleSiblingRef(r: { usedOn: string; merchant: string; cardUser: string }): Ref {
  return {
    sql: `(SELECT CASE WHEN COUNT(*) = 1 THEN MAX(id) END FROM card_charges
           WHERE used_on = ? AND merchant = ? AND card_user = ? AND amount IS NOT NULL)`,
    binds: [r.usedOn, r.merchant, r.cardUser],
  }
}

/** 支出に紐づいた明細データ(支出 1 件の詳しい形)。batch に入れる */
export function chargesOfExpenseStmt(db: D1Database, expenseId: number) {
  return db.prepare('SELECT id, billing_month, used_on, merchant, card_user, amount FROM card_charges WHERE expense_id = ? ORDER BY used_on, id').bind(expenseId)
}

export async function countChargesOfExpense(db: D1Database, expenseId: number) {
  return db.prepare('SELECT count(*) AS n FROM card_charges WHERE expense_id = ?').bind(expenseId).first<{ n: number }>()
}

export async function usedOnOfExpenseCharges(db: D1Database, expenseId: number) {
  const { results } = await db.prepare('SELECT used_on FROM card_charges WHERE expense_id = ?').bind(expenseId).all<{ used_on: string }>()
  return results
}

/** 額のある全部の明細データ(要確認)。batch に入れる */
export function pricedChargesStmt(db: D1Database) {
  return db.prepare(`SELECT id, used_on, merchant, card_user, amount, expense_id, expense_origin FROM card_charges WHERE amount IS NOT NULL`)
}

/** 額のある明細データ 1 つの利用日と額 */
export async function pricedCharge(db: D1Database, id: number) {
  return db.prepare('SELECT used_on, amount FROM card_charges WHERE id = ? AND amount IS NOT NULL').bind(id).first<{ used_on: string; amount: number }>()
}

/** 明細データ 1 つ(人の操作の前の確かめ) */
export async function chargeForAction(db: D1Database, id: number) {
  return db
    .prepare('SELECT id, used_on, amount, expense_id, expense_origin FROM card_charges WHERE id = ?')
    .bind(id)
    .first<{ id: number; used_on: string; amount: number | null; expense_id: number | null; expense_origin: string | null }>()
}

/** 明細データを人の支出に紐づける(読んだ時の紐づけ先 statementExpenseId のときだけ)。batch に入れる */
export function linkToPersonStmt(db: D1Database, chargeId: number, expenseId: number, statementExpenseId: number | null) {
  return db.prepare("UPDATE card_charges SET expense_id = ?, expense_origin = 'person' WHERE id = ? AND expense_id IS ?").bind(expenseId, chargeId, statementExpenseId)
}

/** 明細データを人の支出 expenseId から外す(紐づいているときだけ)。batch に入れる */
export function unlinkStmt(db: D1Database, chargeId: number, expenseId: number) {
  return db.prepare('UPDATE card_charges SET expense_id = NULL, expense_origin = NULL WHERE id = ? AND expense_id = ?').bind(chargeId, expenseId)
}

/** その請求月の取り込み済みの明細データ(取り込みの差の判定。表 C) */
export async function chargesOfBillingMonth(db: D1Database, billingMonth: string) {
  const { results } = await db
    .prepare('SELECT used_on, merchant, card_user, amount_cell, ordinal, payment_type, fee FROM card_charges WHERE billing_month = ?')
    .bind(billingMonth)
    .all<{ used_on: string; merchant: string; card_user: string; amount_cell: string; ordinal: number; payment_type: string; fee: number }>()
  return results
}

/** 同じ batch で入る取り込み(client_request_id で引く)の明細データを入れる。batch に入れる */
export function insertChargeStmt(
  db: D1Database,
  importKey: string,
  billingMonth: string,
  r: ChargeKey & { paymentType: string; amount: number | null; fee: number },
) {
  return db
    .prepare(
      `INSERT INTO card_charges (import_id, billing_month, used_on, merchant, card_user, payment_type, amount_cell, amount, fee, ordinal)
       VALUES ((SELECT id FROM statement_imports WHERE client_request_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(importKey, billingMonth, r.usedOn, r.merchant, r.cardUser, r.paymentType, r.amountCell, r.amount, r.fee, r.ordinal)
}

/** 突き合わせに掛ける明細データ: 利用日が [from, to] の額のある明細データのうち、自由なもの(紐づいていない・未登録の支出)と、同じ batch で自由になるもの。batch に入れる */
export function reconcileRowsStmt(db: D1Database, from: string, to: string, removedExpenseId: number, freedRowIds: number[]) {
  return db
    .prepare(
      `SELECT id, used_on, amount, CASE WHEN expense_origin = 'statement_purchase' THEN expense_id END AS statement_expense_id
       FROM card_charges
       WHERE amount IS NOT NULL AND used_on BETWEEN ? AND ?
         AND (expense_id IS NULL OR expense_origin = 'statement_purchase' OR expense_id = ?
              OR id IN (SELECT value FROM json_each(?)))`,
    )
    .bind(from, to, removedExpenseId, JSON.stringify(freedRowIds))
}

/** 突き合わせが決めた紐づけ: 明細データ r を人の支出 p に紐づける(読んだ時の紐づけ先のときだけ = 書き込みの守り)。batch に入れる */
export function linkRefToPersonStmt(db: D1Database, p: Ref, r: Ref, statementExpenseId: number | null) {
  return db
    .prepare(
      `UPDATE card_charges SET expense_id = ${p.sql}, expense_origin = 'person'
       WHERE id = ${r.sql} AND expense_id IS ?`,
    )
    .bind(...p.binds, ...r.binds, statementExpenseId)
}

/** 明細データ r を、同じ batch で作った未登録の支出(鍵 e で引く)に紐づける(r が紐づいていなくて e があるときだけ)。batch に入れる */
export function linkToStatementExpenseStmt(db: D1Database, e: Ref, r: Ref) {
  return db
    .prepare(
      `UPDATE card_charges SET expense_id = ${e.sql}, expense_origin = 'statement_purchase'
       WHERE id = ${r.sql} AND expense_id IS NULL AND ${e.sql} IS NOT NULL`,
    )
    .bind(...e.binds, ...r.binds, ...e.binds)
}
