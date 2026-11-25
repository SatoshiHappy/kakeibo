// 突き合わせの読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §3.0
import { z } from 'zod'
import { int, intOrNull, text } from '../columns'
import { ADVANCE_OWNER_SQL, AMOUNT_SQL, BY_PERSON_ORIGINS, STANDS_FOR_ROW_ORIGINS } from '../parts'
import { read } from '../run'

/** 日付が [from, to] の紐づいていない人の支出と額(立て替えは明細データの相手にしない = 表 PF の PF7)。書く文が自然な鍵で指すので、鍵の列も読む */
export const freeExpensesInRange = read(
  `SELECT e.id, e.client_request_id, e.occurred_on, pm.card_compatible, ${AMOUNT_SQL} AS amount
   FROM entries e JOIN payment_methods pm ON pm.code = e.payment_method
   WHERE e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND e.occurred_on BETWEEN ? AND ? AND ${ADVANCE_OWNER_SQL} IS NULL
     AND NOT EXISTS (SELECT 1 FROM statement_rows c WHERE c.entry_id = e.id)`,
  z.strictObject({ id: int, client_request_id: text, occurred_on: text, card_compatible: int, amount: int }),
  (from: string, to: string) => [from, to],
)

/** 利用日が [from, to] の明細データの「別の買い物」の組 */
export const rejectionsInRange = read(
  `SELECT mr.statement_row_id, mr.entry_id FROM match_rejections mr
   JOIN statement_rows c ON c.id = mr.statement_row_id WHERE c.occurred_on BETWEEN ? AND ?`,
  z.strictObject({ statement_row_id: int, entry_id: int }),
  (from: string, to: string) => [from, to],
)

/**
 * 突き合わせに掛ける明細データ: 利用日が [from, to] の額のある明細データのうち、自由なもの(紐づいていない・未登録の支出)と、
 * 同じ batch で自由になるもの。書く文が自然な鍵(取り込み先と行の鍵)で指すので鍵の列も、未登録の支出を作るので相手の名前も読む
 */
export const reconcileRows = read(
  `SELECT id, source, row_key, occurred_on, description, amount,
          CASE WHEN entry_origin IN ${STANDS_FOR_ROW_ORIGINS} THEN entry_id END AS unregistered_expense_id
   FROM statement_rows
   WHERE amount IS NOT NULL AND occurred_on BETWEEN ? AND ?
     AND (entry_id IS NULL OR entry_origin IN ${STANDS_FOR_ROW_ORIGINS} OR entry_id = ?
          OR id IN (SELECT value FROM json_each(?)))`,
  z.strictObject({
    id: int,
    source: text,
    row_key: text,
    occurred_on: text,
    description: text,
    amount: int,
    unregistered_expense_id: intOrNull,
  }),
  (from: string, to: string, removedExpenseId: number, freedRowIds: number[]) => [from, to, removedExpenseId, JSON.stringify(freedRowIds)],
)
