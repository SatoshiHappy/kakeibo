// 確かめて保存の画面の口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.7・表 V
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { expenseDetail } from '../services/expenses'
import { receiptDetail } from '../services/receipts'
import { expenseFormQuery } from '../../shared/contracts/inputs'
import { methodsWithCardCompatible } from '../db/payment_methods'
import { itemCategoriesWithRole } from '../db/reads/expenses'
import { run } from '../db/run'
import { stockChoices } from '../db/stock_items'
import { paidFromChoices, paidFromReads } from '../services/paidFrom'

export const expenseForm = new Hono<AppEnv>()

expenseForm.get('/', async (c) => {
  const q = expenseFormQuery.safeParse({ receipt: c.req.query('receipt'), expense: c.req.query('expense') })
  if (!q.success) return c.json({ error: 'invalid_query' }, 400)
  const db = c.var.db

  const expense = q.data.expense === undefined ? null : await expenseDetail(db, q.data.expense)
  if (q.data.expense !== undefined && !expense) return c.json({ error: 'not_found' }, 404)
  const receiptId = q.data.receipt ?? expense?.receiptId ?? null
  const receipt = receiptId === null ? null : await receiptDetail(db, receiptId)
  if (q.data.receipt !== undefined && !receipt) return c.json({ error: 'not_found' }, 404)

  // やめた商品カテゴリ・品物は、直す支出に今付いているものだけ選べる(§1.6)
  const usedItemCategories = new Set(expense?.items.map((i) => i.itemCategoryId) ?? [])
  const usedStock = new Set(expense?.items.map((i) => i.stockItemId).filter((v) => v !== null) ?? [])
  const [itemCategories, methods, stockItems, selectable, walletRows] = await run(db, itemCategoriesWithRole(), methodsWithCardCompatible(), stockChoices(), ...paidFromReads())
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
