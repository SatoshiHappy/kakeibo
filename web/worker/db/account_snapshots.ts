// 口座の内訳の固めた値(account_snapshots)。正本: docs/設計/データと照合.md §1.24・表 AD
import { HOUSEHOLD_ACCOUNT_SQL } from './parts'
import { write } from './run'

export type SnapshotValues = { emergency: number; wedding: number; fixed: number; cardUnbilled: number; receivable: number; reserved: number; budgetRest: number }

/**
 * 同じ batch で前に入れた家計の口座の残高の行(口座・日・入れた人・時刻が同じ行。同じなら後の行)に、内訳を書く。
 * その行が無ければ(家計の口座が無い)0 行
 */
export const insertAccountSnapshot = write(
  `INSERT INTO account_snapshots (balance_id, emergency, wedding, fixed, card_unbilled, receivable, reserved, budget_rest)
   SELECT b.id, ?, ?, ?, ?, ?, ?, ? FROM asset_balances b
   WHERE b.asset_id = ${HOUSEHOLD_ACCOUNT_SQL} AND b.recorded_on = ? AND b.registered_by = ? AND b.created_at = ?
   ORDER BY b.id DESC LIMIT 1`,
  (v: SnapshotValues, recordedOn: string, registeredBy: number, now: string) => [v.emergency, v.wedding, v.fixed, v.cardUnbilled, v.receivable, v.reserved, v.budgetRest, recordedOn, registeredBy, now],
)
