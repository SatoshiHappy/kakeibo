// 支出の行を口の形にする・支出 1 件を読んで組む。支出の口(routes/expenses.ts)と確かめて保存の画面の口(routes/expenseForm.ts)が使う。正本: docs/設計/データと照合.md §4.7
import { adjustmentsOfExpense } from '../db/entry_adjustments'
import { itemsOfExpense } from '../db/items'
import { expenseRow, type ExpenseRow } from '../db/reads/expenses'
import { first, run } from '../db/run'
import { statementRowsOfExpense } from '../db/statement_rows'

export function presentRow(r: ExpenseRow) {
  return {
    id: r.id,
    origin: r.origin,
    receiptId: r.receipt_id,
    occurredOn: r.occurred_on,
    storeName: r.store_name,
    paymentMethod: r.payment_method,
    fromAssetId: r.from_asset_id,
    registeredBy: r.registered_by_name,
    amount: r.amount,
    statementRowCount: r.charge_count,
    diff: r.charge_count > 0 ? (r.charge_total ?? 0) - r.amount : null,
    updatedAt: r.updated_at,
    // 確かめる一覧で人が片付けたか(表 W の W6・W7)
    noStatementAcked: r.no_statement_acked === 1,
    acceptedDiff: r.accepted_diff,
    // 毎月決まった支出から自動で作った(一覧の「自動」の印。データと照合 §4.12)
    recurring: r.recurring_id !== null,
  }
}


/** 支出 1 件の詳しい形(`GET /api/expenses/:id` と確かめて保存の画面の口 §4.7)。無ければ null */
export async function expenseDetail(db: D1Database, id: number) {
  const row = await first(db, expenseRow(id))
  if (!row) return null
  const [items, adjustments, statementRows] = await run(db, itemsOfExpense(id), adjustmentsOfExpense(id), statementRowsOfExpense(id))
  return {
    ...presentRow(row),
    items: items.map((i) => ({
      position: i.position,
      name: i.name,
      itemCategoryId: i.category_id,
      taxRate: i.tax_rate,
      baseAmount: i.base_amount,
      amount: i.amount,
      stockItemId: i.stock_item_id,
      stockQuantity: i.stock_quantity,
    })),
    adjustments: adjustments.map((a) => ({ kind: a.kind, amount: a.amount, taxRate: a.tax_rate })),
    statementRows: statementRows.map((ch) => ({
      id: ch.id,
      billingMonth: ch.billing_month,
      occurredOn: ch.occurred_on,
      description: ch.description,
      cardUser: ch.card_user,
      amount: ch.amount,
    })),
  }
}
