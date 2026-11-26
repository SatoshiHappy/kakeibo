// 明細データ(statement_rows)。正本: docs/設計/データと照合.md §1.9・§2.2〜§2.4・§3.0
// 楽天カードだけの列(請求月・利用者)を NULL 不可で読む文は、取り込み先が楽天カードだけの間の形(取り込み先を足すときに口の形と一緒に直す)
import { z } from 'zod'
import { flag, int, intOrNull, originOrNull, text, textOrNull } from './columns'
import { ROW_BY_KEY, ENTRY_BY_KEY, FREE_PERSON_EXPENSE_SQL, FREE_STATEMENT_ROW_SQL, IMPORT_BY_KEY, rowKeyBinds, UNREGISTERED_EXPENSE_OF_ROW_SQL, type RowKey } from './parts'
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
  `SELECT sr.id, sr.occurred_on, sr.description, sr.card_user, sr.amount, sr.entry_id, sr.entry_origin,
          ${FREE_STATEMENT_ROW_SQL} AS free, ${UNREGISTERED_EXPENSE_OF_ROW_SQL} AS unregistered_expense_id
   FROM statement_rows sr WHERE sr.amount IS NOT NULL`,
  z.strictObject({
    id: int,
    occurred_on: text,
    description: text,
    card_user: text,
    amount: int,
    entry_id: intOrNull,
    entry_origin: originOrNull,
    free: flag,
    unregistered_expense_id: intOrNull,
  }),
)

/** 額のある明細データ 1 つの利用日と額 */
export const pricedStatementRow = read(
  'SELECT occurred_on, amount FROM statement_rows WHERE id = ? AND amount IS NOT NULL',
  z.strictObject({ occurred_on: text, amount: int }),
  (id: number) => [id],
)

/** 明細データ 1 つ(人の操作の前の確かめ) */
export const statementRowForAction = read(
  `SELECT sr.id, sr.occurred_on, sr.amount, sr.entry_id, sr.entry_origin, ${UNREGISTERED_EXPENSE_OF_ROW_SQL} AS unregistered_expense_id
   FROM statement_rows sr WHERE sr.id = ?`,
  z.strictObject({ id: int, occurred_on: text, amount: intOrNull, entry_id: intOrNull, entry_origin: originOrNull, unregistered_expense_id: intOrNull }),
  (id: number) => [id],
)

/** 明細データを人の支出に紐づける(読んだ時の紐づけ先 unregisteredExpenseId のときだけ。支出が消されていたら外部キーで断る) */
export const linkToPerson = write(
  "UPDATE statement_rows SET entry_id = ?, entry_origin = 'person' WHERE id = ? AND entry_id IS ?",
  (statementRowId: number, expenseId: number, unregisteredExpenseId: number | null) => [expenseId, statementRowId, unregisteredExpenseId],
)

/**
 * linkToPerson の直後に置き、明細データがその支出に紐づいていなければ(読んだ後に紐づけ先が変わった)row_key を NULL にして
 * NOT NULL で batch ごと断る(表 VR の VR17。明細データは消さないので、断る相手の行がいつもある)
 */
export const refuseUnlinked = write('UPDATE statement_rows SET row_key = NULL WHERE id = ? AND entry_id IS NOT ?', (statementRowId: number, expenseId: number) => [
  statementRowId,
  expenseId,
])

/** 手で紐づける batch が refuseUnlinked で断られた誤りか */
export const isRefusedLink = (e: unknown) => e instanceof Error && e.message.includes('NOT NULL constraint failed: statement_rows.row_key')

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
 * 突き合わせが決めた紐づけ: 明細データ r を人の支出(鍵 expense.key)に紐づける(表 VR の VR21〜VR24)。書くのは次の全部が読んだときのままのときだけ:
 * r の紐づけ先が unregisteredExpenseId(VR21 の書き込みの守り)・支出があり、版が expense.version(null = 同じ batch で作る・版を進める支出なので照らさない)・
 * 自由(FREE_PERSON_EXPENSE_SQL)・その組が「別の買い物」でない。書けなかったときに断るかは、直後の refuseStaleAutoLink が決める。
 * 支出は自然な鍵で引くが、版と自由の条件を同じ行に掛けるので ENTRY_BY_KEY でなく別名 e の FROM にする(FREE_PERSON_EXPENSE_SQL は e を見る)
 */
export const linkKeyToPerson = write(
  `UPDATE statement_rows SET entry_id = m.id, entry_origin = 'person'
   FROM (SELECT e.id FROM entries e WHERE e.client_request_id = ? AND (? IS NULL OR e.updated_at = ?) AND ${FREE_PERSON_EXPENSE_SQL}) AS m
   WHERE statement_rows.id = ${ROW_BY_KEY} AND statement_rows.entry_id IS ?
     AND NOT EXISTS (SELECT 1 FROM match_rejections mr WHERE mr.entry_id = m.id AND mr.statement_row_id = statement_rows.id)`,
  (expense: { key: string; version: string | null }, r: RowKey, unregisteredExpenseId: number | null) => [
    expense.key,
    expense.version,
    expense.version,
    ...rowKeyBinds(r),
    unregisteredExpenseId,
  ],
)

/**
 * linkKeyToPerson の直後に置き、r の紐づけ先がまだ読んだときのまま(= 支出の側が読んだときのままでなく、紐づけなかった)なら
 * source を NULL にして NOT NULL で batch ごと断る(VR22)。r の紐づけ先が変わっていた(VR21)・紐づけた(VR24)ときは何もしない
 */
export const refuseStaleAutoLink = write(`UPDATE statement_rows SET source = NULL WHERE id = ${ROW_BY_KEY} AND entry_id IS ?`, (r: RowKey, unregisteredExpenseId: number | null) => [
  ...rowKeyBinds(r),
  unregisteredExpenseId,
])

/** 突き合わせの batch が refuseStaleAutoLink で断られた誤りか(利用者の口は口の本体を 1 回やり直す = VR22) */
export const isStaleAutoLink = (e: unknown) => e instanceof Error && e.message.includes('NOT NULL constraint failed: statement_rows.source')

/**
 * 明細データ r を、同じ batch で作った未登録の支出(鍵 expenseKey)に紐づける(r が紐づいていないときだけ)。
 * 読んだ後にほかの端末が r を紐づけていたら何もせず、作った支出は同じ batch の deleteUnlinkedCreated が消す
 */
export const linkToUnregisteredExpense = write(
  `UPDATE statement_rows SET entry_id = ${ENTRY_BY_KEY}, entry_origin = 'statement_purchase'
   WHERE id = ${ROW_BY_KEY} AND entry_id IS NULL`,
  (expenseKey: string, r: RowKey) => [expenseKey, ...rowKeyBinds(r)],
)
