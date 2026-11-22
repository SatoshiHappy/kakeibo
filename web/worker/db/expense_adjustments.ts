// 支出の値引き・外税の調整(expense_adjustments)。正本: docs/設計/データと照合.md §1.6
import type { Ref } from './ref'

/** batch に入れる */
export function insertAdjustmentStmt(db: D1Database, expense: Ref, a: { kind: string; amount: number; taxRate: number | null }) {
  return db
    .prepare(`INSERT INTO expense_adjustments (expense_id, kind, amount, tax_rate) VALUES (${expense.sql}, ?, ?, ?)`)
    .bind(...expense.binds, a.kind, a.amount, a.taxRate)
}

/** 支出 1 件の調整(詳しい形)。batch に入れる */
export function adjustmentsOfExpenseStmt(db: D1Database, expenseId: number) {
  return db.prepare('SELECT kind, amount, tax_rate FROM expense_adjustments WHERE expense_id = ? ORDER BY id').bind(expenseId)
}

/** batch に入れる */
export function deleteAdjustmentsStmt(db: D1Database, expenseId: number) {
  return db.prepare('DELETE FROM expense_adjustments WHERE expense_id = ?').bind(expenseId)
}
