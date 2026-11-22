// 明細データ(card_charges)。正本: docs/設計/データと照合.md §1.9・§2.2〜§2.4・§3.0
import { z } from 'zod'
import { int, intOrNull, text, textOrNull } from './columns'
import { CHARGE_BY_KEY, EXPENSE_BY_KEY, IMPORT_BY_KEY, chargeKeyBinds, type ChargeKey } from './parts'
import { read, write } from './run'

/** 支出に紐づいた明細データ(支出 1 件の詳しい形) */
export const chargesOfExpense = read(
  'SELECT id, billing_month, used_on, merchant, card_user, amount FROM card_charges WHERE expense_id = ? ORDER BY used_on, id',
  z.strictObject({ id: int, billing_month: text, used_on: text, merchant: text, card_user: text, amount: intOrNull }),
  (expenseId: number) => [expenseId],
)

export const countChargesOfExpense = read('SELECT count(*) AS n FROM card_charges WHERE expense_id = ?', z.strictObject({ n: int }), (expenseId: number) => [expenseId])

export const usedOnOfExpenseCharges = read('SELECT used_on FROM card_charges WHERE expense_id = ?', z.strictObject({ used_on: text }), (expenseId: number) => [expenseId])

/** 額のある全部の明細データ(要確認) */
export const pricedCharges = read(
  `SELECT id, used_on, merchant, card_user, amount, expense_id, expense_origin FROM card_charges WHERE amount IS NOT NULL`,
  z.strictObject({ id: int, used_on: text, merchant: text, card_user: text, amount: int, expense_id: intOrNull, expense_origin: textOrNull }),
)

/** 額のある明細データ 1 つの利用日と額 */
export const pricedCharge = read(
  'SELECT used_on, amount FROM card_charges WHERE id = ? AND amount IS NOT NULL',
  z.strictObject({ used_on: text, amount: int }),
  (id: number) => [id],
)

/** 明細データ 1 つ(人の操作の前の確かめ) */
export const chargeForAction = read(
  'SELECT id, used_on, amount, expense_id, expense_origin FROM card_charges WHERE id = ?',
  z.strictObject({ id: int, used_on: text, amount: intOrNull, expense_id: intOrNull, expense_origin: textOrNull }),
  (id: number) => [id],
)

/** 明細データを人の支出に紐づける(読んだ時の紐づけ先 statementExpenseId のときだけ) */
export const linkToPerson = write(
  "UPDATE card_charges SET expense_id = ?, expense_origin = 'person' WHERE id = ? AND expense_id IS ?",
  (chargeId: number, expenseId: number, statementExpenseId: number | null) => [expenseId, chargeId, statementExpenseId],
)

/** 明細データを人の支出 expenseId から外す(紐づいているときだけ) */
export const unlink = write('UPDATE card_charges SET expense_id = NULL, expense_origin = NULL WHERE id = ? AND expense_id = ?', (chargeId: number, expenseId: number) => [
  chargeId,
  expenseId,
])

/** その請求月の取り込み済みの明細データ(取り込みの差の判定。表 C) */
export const chargesOfBillingMonth = read(
  'SELECT used_on, merchant, card_user, amount_cell, ordinal, payment_type, fee FROM card_charges WHERE billing_month = ?',
  z.strictObject({ used_on: text, merchant: text, card_user: text, amount_cell: text, ordinal: int, payment_type: text, fee: int }),
  (billingMonth: string) => [billingMonth],
)

/** 同じ batch で入る取り込み(client_request_id で引く)の明細データを入れる */
export const insertCharge = write(
  `INSERT INTO card_charges (import_id, billing_month, used_on, merchant, card_user, payment_type, amount_cell, amount, fee, ordinal)
   VALUES (${IMPORT_BY_KEY}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (importKey: string, r: ChargeKey & { paymentType: string; amount: number | null; fee: number }) => [
    importKey,
    r.billingMonth,
    r.usedOn,
    r.merchant,
    r.cardUser,
    r.paymentType,
    r.amountCell,
    r.amount,
    r.fee,
    r.ordinal,
  ],
)

/**
 * 突き合わせに掛ける明細データ: 利用日が [from, to] の額のある明細データのうち、自由なもの(紐づいていない・未登録の支出)と、
 * 同じ batch で自由になるもの。書く文が自然な鍵で指すので、鍵の列も読む
 */
export const reconcileRows = read(
  `SELECT id, billing_month, used_on, merchant, card_user, amount_cell, ordinal, amount,
          CASE WHEN expense_origin = 'statement_purchase' THEN expense_id END AS statement_expense_id
   FROM card_charges
   WHERE amount IS NOT NULL AND used_on BETWEEN ? AND ?
     AND (expense_id IS NULL OR expense_origin = 'statement_purchase' OR expense_id = ?
          OR id IN (SELECT value FROM json_each(?)))`,
  z.strictObject({
    id: int,
    billing_month: text,
    used_on: text,
    merchant: text,
    card_user: text,
    amount_cell: text,
    ordinal: int,
    amount: int,
    statement_expense_id: intOrNull,
  }),
  (from: string, to: string, removedExpenseId: number, freedRowIds: number[]) => [from, to, removedExpenseId, JSON.stringify(freedRowIds)],
)

/**
 * 突き合わせが決めた紐づけ: 明細データ r を人の支出(鍵 expenseKey)に紐づける(読んだ時の紐づけ先のときだけ = 書き込みの守り)。
 * 読んだ後にほかの端末が支出を消していたら、無い id 0(id は 1 から)を書いて外部キーで batch ごと断る
 * (何もしないで通すと、同じ batch で入る明細データがどの支出にも紐づかず合計から抜けるため。口は外部キーの誤りを今までどおり返す)
 */
export const linkKeyToPerson = write(
  `UPDATE card_charges SET expense_id = COALESCE(${EXPENSE_BY_KEY}, 0), expense_origin = 'person'
   WHERE id = ${CHARGE_BY_KEY} AND expense_id IS ?`,
  (expenseKey: string, r: ChargeKey, statementExpenseId: number | null) => [expenseKey, ...chargeKeyBinds(r), statementExpenseId],
)

/** 明細データ r を、同じ batch で作った未登録の支出(鍵 expenseKey)に紐づける(r が紐づいていなくて支出があるときだけ) */
export const linkToStatementExpense = write(
  `UPDATE card_charges SET expense_id = ${EXPENSE_BY_KEY}, expense_origin = 'statement_purchase'
   WHERE id = ${CHARGE_BY_KEY} AND expense_id IS NULL AND ${EXPENSE_BY_KEY} IS NOT NULL`,
  (expenseKey: string, r: ChargeKey) => [expenseKey, ...chargeKeyBinds(r), expenseKey],
)
