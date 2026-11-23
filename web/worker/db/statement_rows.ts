// 明細データ(statement_rows)。正本: docs/設計/データと照合.md §1.9・§2.2〜§2.4・§3.0
// 楽天カードだけの列(請求月・利用者)を NULL 不可で読む文は、取り込み先が楽天カードだけの間の形(取り込み先を足すときに口の形と一緒に直す)
import { z } from 'zod'
import { int, intOrNull, originOrNull, text, textOrNull } from './columns'
import { ROW_BY_KEY, ENTRY_BY_KEY, IMPORT_BY_KEY, rowKeyBinds, type RowKey } from './parts'
import { read, write } from './run'

/** 支出に紐づいた明細データ(支出 1 件の詳しい形) */
export const statementRowsOfExpense = read(
  'SELECT id, billing_month, occurred_on, description, card_user, amount FROM statement_rows WHERE entry_id = ? ORDER BY occurred_on, id',
  z.strictObject({ id: int, billing_month: text, occurred_on: text, description: text, card_user: text, amount: intOrNull }),
  (expenseId: number) => [expenseId],
)

export const countStatementRowsOfExpense = read('SELECT count(*) AS n FROM statement_rows WHERE entry_id = ?', z.strictObject({ n: int }), (expenseId: number) => [expenseId])

export const occurredOnOfExpenseStatementRows = read('SELECT occurred_on FROM statement_rows WHERE entry_id = ?', z.strictObject({ occurred_on: text }), (expenseId: number) => [expenseId])

/** 額のある全部の明細データ(要確認) */
export const pricedStatementRows = read(
  `SELECT id, occurred_on, description, card_user, amount, entry_id, entry_origin FROM statement_rows WHERE amount IS NOT NULL`,
  z.strictObject({ id: int, occurred_on: text, description: text, card_user: text, amount: int, entry_id: intOrNull, entry_origin: originOrNull }),
)

/** 額のある明細データ 1 つの利用日と額 */
export const pricedStatementRow = read(
  'SELECT occurred_on, amount FROM statement_rows WHERE id = ? AND amount IS NOT NULL',
  z.strictObject({ occurred_on: text, amount: int }),
  (id: number) => [id],
)

/** 明細データ 1 つ(人の操作の前の確かめ) */
export const statementRowForAction = read(
  'SELECT id, occurred_on, amount, entry_id, entry_origin FROM statement_rows WHERE id = ?',
  z.strictObject({ id: int, occurred_on: text, amount: intOrNull, entry_id: intOrNull, entry_origin: originOrNull }),
  (id: number) => [id],
)

/** 明細データを人の支出に紐づける(読んだ時の紐づけ先 unregisteredExpenseId のときだけ) */
export const linkToPerson = write(
  "UPDATE statement_rows SET entry_id = ?, entry_origin = 'person' WHERE id = ? AND entry_id IS ?",
  (statementRowId: number, expenseId: number, unregisteredExpenseId: number | null) => [expenseId, statementRowId, unregisteredExpenseId],
)

/** 明細データを人の支出 expenseId から外す(紐づいているときだけ) */
export const unlink = write('UPDATE statement_rows SET entry_id = NULL, entry_origin = NULL WHERE id = ? AND entry_id = ?', (statementRowId: number, expenseId: number) => [
  statementRowId,
  expenseId,
])

/** その取り込み先・請求月の取り込み済みの明細データ(取り込みの差の判定。表 C) */
export const rowsOfBillingMonth = read(
  'SELECT row_key, payment_type, fee FROM statement_rows WHERE source = ? AND billing_month = ?',
  z.strictObject({ row_key: text, payment_type: textOrNull, fee: int }),
  (source: string, billingMonth: string) => [source, billingMonth],
)

export type NewStatementRow = {
  key: RowKey
  occurredOn: string
  description: string
  direction: 'out' | 'in'
  amount: number | null
  fee: number
  /** 楽天カードだけの列(ほかの取り込み先は null) */
  billingMonth: string | null
  cardUser: string | null
  paymentType: string | null
  /** 楽天: 列「{M}月支払金額」「当月請求額」の書いてあるままの文字 */
  monthPaymentCell: string | null
  billedCell: string | null
}

/** 同じ batch で入る取り込み(client_request_id で引く)の明細データを入れる。取り込み先は鍵の取り込み先(取り込みと食い違えば外部キーが断る) */
export const insertStatementRow = write(
  `INSERT INTO statement_rows (import_id, source, row_key, occurred_on, description, direction, amount, fee, billing_month, card_user, payment_type, month_payment_cell, billed_cell)
   VALUES (${IMPORT_BY_KEY}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (importKey: string, r: NewStatementRow) => [
    importKey,
    r.key.source,
    r.key.rowKey,
    r.occurredOn,
    r.description,
    r.direction,
    r.amount,
    r.fee,
    r.billingMonth,
    r.cardUser,
    r.paymentType,
    r.monthPaymentCell,
    r.billedCell,
  ],
)

/**
 * 突き合わせが決めた紐づけ: 明細データ r を人の支出(鍵 expenseKey)に紐づける(読んだ時の紐づけ先のときだけ = 書き込みの守り)。
 * 読んだ後にほかの端末が支出を消していたら、無い id 0(id は 1 から)を書いて外部キーで batch ごと断る
 * (何もしないで通すと、同じ batch で入る明細データがどの支出にも紐づかず合計から抜けるため。口は外部キーの誤りを今までどおり返す)
 */
export const linkKeyToPerson = write(
  `UPDATE statement_rows SET entry_id = COALESCE(${ENTRY_BY_KEY}, 0), entry_origin = 'person'
   WHERE id = ${ROW_BY_KEY} AND entry_id IS ?`,
  (expenseKey: string, r: RowKey, unregisteredExpenseId: number | null) => [expenseKey, ...rowKeyBinds(r), unregisteredExpenseId],
)

/**
 * 明細データ r を、同じ batch で作った未登録の支出(鍵 expenseKey)に紐づける(r が紐づいていないときだけ)。
 * 読んだ後にほかの端末が r を紐づけていたら何もせず、作った支出は同じ batch の deleteUnlinkedCreated が消す
 */
export const linkToUnregisteredExpense = write(
  `UPDATE statement_rows SET entry_id = ${ENTRY_BY_KEY}, entry_origin = 'statement_purchase'
   WHERE id = ${ROW_BY_KEY} AND entry_id IS NULL`,
  (expenseKey: string, r: RowKey) => [expenseKey, ...rowKeyBinds(r)],
)
