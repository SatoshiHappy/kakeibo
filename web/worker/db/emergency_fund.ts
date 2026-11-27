// もしもの時のお金(emergency_fund。世帯で 1 行)。正本: docs/設計/データと照合.md §1.26・表 AB
import { z } from 'zod'
import { int } from './columns'
import { read, write } from './run'

/** もしもの時のお金の額(入れていなければ 0 行) */
export const emergencyFund = read('SELECT amount FROM emergency_fund WHERE id = 1', z.strictObject({ amount: int }))

/** もしもの時のお金の額を書く(1 行を置き換える) */
export const upsertEmergencyFund = write(
  `INSERT INTO emergency_fund (id, amount, updated_at) VALUES (1, ?, ?)
   ON CONFLICT (id) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at`,
  (amount: number, now: string) => [amount, now],
)
