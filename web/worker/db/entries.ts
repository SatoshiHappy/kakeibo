// 入出金(entries)。今の口が作るのは支出だけ。正本: docs/設計/データと照合.md §1.6・§2.2〜§2.4
import { isRefusedLink } from './statement_rows'
import { z } from 'zod'
import type { OriginCode } from '../../shared/origins'
import { int, intOrNull, origin, text, textOrNull } from './columns'
import { BUMP_VERSION_SQL, BY_PERSON_ORIGINS, ORPHAN_UNREGISTERED_SQL, ROW_BY_KEY, rowKeyBinds, type RowKey } from './parts'
import { read, write } from './run'

/** 送り直しの確かめ: その要求が作った支出と、作った時の版 */
export const expenseCreatedByRequest = read(
  'SELECT id, created_at FROM entries WHERE client_request_id = ?',
  z.strictObject({ id: int, created_at: text }),
  (clientRequestId: string) => [clientRequestId],
)

export type NewExpense = {
  origin: OriginCode
  /** client_request_id(同じ batch の後の文はこれで支出を指す) */
  key: string
  receiptId: number | null
  /** 手数料の支出が指す明細データ(ほかは null) */
  feeRow: RowKey | null
  recurringId: number | null
  occurredOn: string
  storeName: string
  paymentMethod: string
  /** 出る資産(支払元が人の財布のときその財布。ほかは null = 表 PF) */
  fromAssetId: number | null
  /** 登録者。未登録の支出・手数料の支出は null(用語集「未登録 = 登録者がいない」) */
  registeredBy: number | null
}

/**
 * 支出を作る。人の保存・未登録の支出・手数料・繰り返し入力の 4 つの出所が使う 1 つの文(列を足すときはここだけ。基盤 §8.3 の段 5)。
 * 出る資産は支払元が人の財布のときだけ持つ(表 PF。ほかは空 = 表 AS の 1 行)
 */
export const insertExpense = write(
  `INSERT INTO entries (kind, origin, client_request_id, receipt_id, fee_row_id, recurring_id, occurred_on, store_name, payment_method, from_asset_id, registered_by, created_at, updated_at)
   VALUES ('expense', ?, ?, ?, ${ROW_BY_KEY}, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (e: NewExpense, now: string) => [
    e.origin,
    e.key,
    e.receiptId,
    ...rowKeyBinds(e.feeRow),
    e.recurringId,
    e.occurredOn,
    e.storeName,
    e.paymentMethod,
    e.fromAssetId,
    e.registeredBy,
    now,
    now,
  ],
)


const claimRow = write(
  `UPDATE entries SET occurred_on = ?, store_name = ?, payment_method = ?, from_asset_id = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ? AND updated_at = ?`,
  (id: number, body: EditedHead, now: string) => [
    body.occurredOn,
    body.storeName,
    body.paymentMethod,
    body.fromAssetId,
    now,
    now,
    id,
    body.baseUpdatedAt,
  ],
)
type EditedHead = { occurredOn: string; storeName: string; paymentMethod: string; fromAssetId: number | null; baseUpdatedAt: string }
/**
 * 直前の文が 1 行を変えていなければ、支出 id の行の updated_at を NULL にして NOT NULL で batch ごと断る(読んだ版で書けなかった = 表 VR)。
 * 支出の行が無ければ(直前の文が消した・ほかの端末が消した)何もしない。changes() は同じ batch の直前の文の数
 */
export const refuseUnclaimed = write('UPDATE entries SET updated_at = CASE WHEN changes() = 1 THEN updated_at END WHERE id = ?', (id: number) => [id])

/**
 * 直す batch の先頭の 2 文: 読んだ版(baseUpdatedAt)のときだけ支出の行を書き換えて版を進め、進めなかったら(読んだ後にほかの直しが入った)
 * 2 文目が updated_at を NULL にして NOT NULL で batch ごと断る(後の商品の消し・入れ直しも何も残らない)。changes() は同じ batch の直前の文の数
 */
export function claimVersion(id: number, body: EditedHead, now: string) {
  return [claimRow(id, body, now), refuseUnclaimed(id)] as const
}

/**
 * 直す batch が断られた誤りか: 読んだ版でない(claimVersion が updated_at を NULL にした)か、読んだ後にほかの端末が支出を消した
 * (商品を入れ直す insertItem の entry_id が NULL)。どちらも口は changed で返し、開き直させる
 */
export const isRefusedEdit = (e: unknown) => e instanceof Error && /NOT NULL constraint failed: (entries\.updated_at|items\.entry_id)/.test(e.message)

/** batch が、立て替えの支出に明細データを紐づけようとして断られた誤りか(トリガー。表 PF の PF7。読んでから書くまでの間の割り込み) */
export const isWalletWithStatement = (e: unknown) => e instanceof Error && e.message.includes('wallet_with_statement')

/**
 * 支出を書き換える・紐づける batch が、口が読んだ後の変化で断られた誤りか(表 VR の読み直しの規則。口は対象を読み直し、無ければ 404、あれば 409 changed)。
 * 読んだ版でない・書く時に支出が無い(isRefusedEdit)・明細データの紐づけ先が変わった(isRefusedLink)・立て替えにされた(PF7)・消された支出を指した(外部キー)
 */
export const isChangedAfterRead = (e: unknown) =>
  isRefusedEdit(e) || isRefusedLink(e) || isWalletWithStatement(e) || (e instanceof Error && e.message.includes('FOREIGN KEY constraint failed'))

/** 作る batch が、同じ要求の ID(client_request_id)の入出金がもうあって断られた誤りか(送り直し・同じ日の繰り返し入力) */
export const isDuplicateEntryRequest = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: entries.client_request_id')

/** 作る batch が、同じレシートの支出がもうあって断られた誤りか(同じ下書きの 2 回目の保存) */
export const isReceiptAlreadySaved = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: entries.receipt_id')

const claimVersionOnly = write(`UPDATE entries SET updated_at = ${BUMP_VERSION_SQL} WHERE id = ? AND updated_at = ?`, (id: number, baseUpdatedAt: string, now: string) => [
  now,
  now,
  id,
  baseUpdatedAt,
])

/** 読んだ版(baseUpdatedAt)のときだけ版を進め、進めなかったら batch ごと断る(商品カテゴリだけ直す batch の先頭の 2 文。表 VR の VR10) */
export function claimVersionOf(id: number, baseUpdatedAt: string, now: string) {
  return [claimVersionOnly(id, baseUpdatedAt, now), refuseUnclaimed(id)] as const
}

/** 直す・消す前の確かめ(出所・日付・版・自然な鍵)。支出だけ(収入・資金移動の id は支出の口から見えない) */
export const expenseForEdit = read(
  "SELECT origin, occurred_on, updated_at, client_request_id, payment_method, from_asset_id FROM entries WHERE id = ? AND kind = 'expense'",
  z.strictObject({ origin, occurred_on: text, updated_at: text, client_request_id: text, payment_method: text, from_asset_id: intOrNull }),
  (id: number) => [id],
)

/** 読んだ版(baseUpdatedAt)のときだけ消す(消せなかったら続く refuseUnclaimed が batch ごと断る = 表 VR の VR4) */
const deleteExpenseAt = write('DELETE FROM entries WHERE id = ? AND updated_at = ?', (id: number, baseUpdatedAt: string) => [id, baseUpdatedAt])

/** 消す batch の先頭の 2 文 */
export function deleteExpense(id: number, baseUpdatedAt: string) {
  return [deleteExpenseAt(id, baseUpdatedAt), refuseUnclaimed(id)] as const
}

/** 人の支出 1 件の id・自然な鍵(client_request_id。精算済みの印を移す carrySettlement が使う)・日付・決済方法(人の操作の前の確かめ) */
export const personExpense = read(
  `SELECT id, client_request_id, occurred_on, payment_method FROM entries WHERE id = ? AND kind = 'expense' AND origin IN ${BY_PERSON_ORIGINS}`,
  z.strictObject({ id: int, client_request_id: text, occurred_on: text, payment_method: text }),
  (id: number) => [id],
)

/** まとめる(§2.4): どの明細データからも指されなくなった未登録の支出を消す */
export const deleteOrphanUnregisteredExpense = write(
  `DELETE FROM entries WHERE ${ORPHAN_UNREGISTERED_SQL}`,
  (id: number) => [id, id],
)

/**
 * この batch で作った未登録の支出(鍵 keys)のうち、どの明細データからも指されないものを消す(他の人が先に同じ明細データを紐づけたとき)。
 * 鍵は json_each で 1 つの値として渡す(D1 は 1 つの文に束ねる値が 100 まで。作る件数に上限が無く、金融機関の明細の取り込みでは 100 件を超えうる)
 */
export const deleteUnlinkedCreated = write(
  `DELETE FROM entries WHERE client_request_id IN (SELECT value FROM json_each(?))
   AND NOT EXISTS (SELECT 1 FROM statement_rows WHERE entry_id = entries.id)`,
  (keys: string[]) => [JSON.stringify(keys)],
)

/** いちばん古い支出の日(無ければ d = null) */
export const firstOccurredOn = read("SELECT MIN(occurred_on) AS d FROM entries WHERE kind = 'expense'", z.strictObject({ d: textOrNull }))
