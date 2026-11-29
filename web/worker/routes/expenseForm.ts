// 確かめて保存の画面の口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.7・表 V
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { expenseDetail } from '../services/expenses'
import { receiptDetail } from '../services/receipts'
import { expenseFormQuery } from '../../shared/contracts/inputs'
import { methodsWithCardCompatible } from '../db/payment_methods'
import { itemCategoriesWithRole } from '../db/reads/expenses'
import { ok, transact } from '../db/run'
import { stockChoices } from '../db/stock_items'
import { paidFromChoices, paidFromReads } from '../services/paidFrom'

export const expenseForm = new Hono<AppEnv>()

expenseForm.get('/', async (c) => {
  const q = expenseFormQuery.safeParse({ receipt: c.req.query('receipt'), expense: c.req.query('expense') })
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const { expense: expenseId, receipt: receiptQuery } = q.data
  const now = new Date()
  const r = transact(c.var.db, (t) => {
    const expense = expenseId === undefined ? null : expenseDetail(t, expenseId)
    if (expenseId !== undefined && !expense) return t.refuse('not_found')
    const receiptId = receiptQuery ?? expense?.receiptId ?? null
    const receipt = receiptId === null ? null : receiptDetail(t, receiptId, now)
    if (receiptQuery !== undefined && !receipt) return t.refuse('not_found')
    return ok({ expense, receipt, lists: t.run(itemCategoriesWithRole(), methodsWithCardCompatible(), stockChoices(), ...paidFromReads()) })
  })
  if (!r.ok) return c.json({ error: r.error }, 404)
  const { expense, receipt } = r.value
  const [itemCategories, methods, stockItems, selectable, walletRows] = r.value.lists
  // やめた商品カテゴリ・品物は、直す支出に今付いているものだけ選べる(§1.6)
  const usedItemCategories = new Set(expense?.items.map((i) => i.itemCategoryId) ?? [])
  const usedStock = new Set(expense?.items.map((i) => i.stockItemId).filter((v) => v !== null) ?? [])
  const choices = paidFromChoices(selectable, walletRows, c.get('user').id)
  return c.json({
    itemCategories: itemCategories
      .filter((r) => r.retired === 0 || usedItemCategories.has(r.id))
      .map((r) => ({ id: r.id, name: r.name, kind: r.kind, retired: r.retired === 1, systemRole: r.systemRole })),
    paymentMethods: methods.map((r) => ({ code: r.code, label: r.label, cardCompatible: r.card_compatible === 1 })),
    ...choices,
    stockItems: stockItems
      .filter((r) => r.retired === 0 || usedStock.has(r.id))
      .map((r) => ({ id: r.id, name: r.name, retired: r.retired === 1 })),
    receipt,
    expense,
  })
})
