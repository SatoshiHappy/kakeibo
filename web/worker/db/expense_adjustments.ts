// 支出の値引き・外税の調整(expense_adjustments)。正本: docs/設計/データと照合.md §1.6
import { z } from 'zod'
import { int, intOrNull, text } from './columns'
import { EXPENSE_BY_KEY } from './parts'
import { read, write } from './run'

/** 支出(鍵 expenseKey)の調整を入れる */
export const insertAdjustment = write(
  `INSERT INTO expense_adjustments (expense_id, kind, amount, tax_rate) VALUES (${EXPENSE_BY_KEY}, ?, ?, ?)`,
  (expenseKey: string, a: { kind: string; amount: number; taxRate: number | null }) => [expenseKey, a.kind, a.amount, a.taxRate],
)

/** 支出 1 件の調整(詳しい形) */
export const adjustmentsOfExpense = read(
  'SELECT kind, amount, tax_rate FROM expense_adjustments WHERE expense_id = ? ORDER BY id',
  z.strictObject({ kind: text, amount: int, tax_rate: intOrNull }),
  (expenseId: number) => [expenseId],
)

export const deleteAdjustments = write('DELETE FROM expense_adjustments WHERE expense_id = ?', (expenseId: number) => [expenseId])
