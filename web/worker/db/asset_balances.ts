// 残高の更新(asset_balances)。正本: docs/設計/データと照合.md §1.23・表 AB
import { z } from 'zod'
import { int, text } from './columns'
import { HOUSEHOLD_ACCOUNT_SQL } from './parts'
import { read, write } from './run'

/** 家計の口座の最後の残高の更新(最も新しい日。同じ日なら後に入れた行)。無ければ 0 行 */
export const latestHouseholdBalance = read(
  `SELECT recorded_on, amount FROM asset_balances WHERE asset_id = ${HOUSEHOLD_ACCOUNT_SQL} ORDER BY recorded_on DESC, id DESC LIMIT 1`,
  z.strictObject({ recorded_on: text, amount: int }),
)

/** 家計の口座の残高を記録する(家計の口座が無ければ 0 行) */
export const insertHouseholdBalance = write(
  `INSERT INTO asset_balances (asset_id, recorded_on, amount, registered_by, created_at)
   SELECT ${HOUSEHOLD_ACCOUNT_SQL}, ?, ?, ?, ? WHERE ${HOUSEHOLD_ACCOUNT_SQL} IS NOT NULL`,
  (recordedOn: string, amount: number, registeredBy: number, now: string) => [recordedOn, amount, registeredBy, now],
)
