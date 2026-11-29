// 入出金(entries)。今の口が作るのは支出だけ。正本: docs/設計/データと照合.md §1.6・§2.2〜§2.4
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


/** 直す支出の頭(日付・店・支払元)を書き換えて版を進める(出所・読んだ版 = 表 VR の VR3 は、同じ tx の中で口が読んで確かめる) */
export const updateExpenseHead = write(
  `UPDATE entries SET occurred_on = ?, store_name = ?, payment_method = ?, from_asset_id = ?, updated_at = ${BUMP_VERSION_SQL} WHERE id = ?`,
  (id: number, body: EditedHead, now: string) => [body.occurredOn, body.storeName, body.paymentMethod, body.fromAssetId, now, now, id],
)
type EditedHead = { occurredOn: string; storeName: string; paymentMethod: string; fromAssetId: number | null }

/** 作る batch が、同じ要求の ID(client_request_id)の入出金がもうあって断られた誤りか(送り直し・同じ日の繰り返し入力) */
export const isDuplicateEntryRequest = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: entries.client_request_id')

/** 支出の版を進める(商品カテゴリだけ直すとき。読んだ版 = 表 VR の VR8 は、同じ tx の中で口が読んで確かめる) */
export const bumpVersion = write(`UPDATE entries SET updated_at = ${BUMP_VERSION_SQL} WHERE id = ?`, (id: number, now: string) => [now, now, id])

/** 直す・消す前の確かめ(出所・日付・版・自然な鍵)。支出だけ(収入・資金移動の id は支出の口から見えない) */
export const expenseForEdit = read(
  "SELECT origin, occurred_on, updated_at, client_request_id, payment_method, from_asset_id FROM entries WHERE id = ? AND kind = 'expense'",
  z.strictObject({ origin, occurred_on: text, updated_at: text, client_request_id: text, payment_method: text, from_asset_id: intOrNull }),
  (id: number) => [id],
)

/** 支出を消す(出所・読んだ版 = 表 VR の VR2・VR3 は、同じ tx の中で口が読んで確かめる) */
export const deleteExpense = write('DELETE FROM entries WHERE id = ?', (id: number) => [id])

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
