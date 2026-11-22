// 「別の買い物」の組(match_rejections)。正本: docs/設計/データと照合.md §1.10・§2.2
import { z } from 'zod'
import { int } from './columns'
import { read, write } from './run'

/** 全部の組(要確認) */
export const allRejections = read('SELECT card_charge_id, expense_id FROM match_rejections', z.strictObject({ card_charge_id: int, expense_id: int }))

/** 組を入れる(あれば何もしない) */
export const insertRejection = write(
  `INSERT INTO match_rejections (card_charge_id, expense_id, rejected_by, rejected_at) VALUES (?, ?, ?, ?)
   ON CONFLICT (card_charge_id, expense_id) DO NOTHING`,
  (chargeId: number, expenseId: number, rejectedBy: number, at: string) => [chargeId, expenseId, rejectedBy, at],
)

export const rejectedExpensesOf = read('SELECT expense_id FROM match_rejections WHERE card_charge_id = ?', z.strictObject({ expense_id: int }), (chargeId: number) => [
  chargeId,
])
