// 明細の取り込みの口。正本: docs/設計/データと照合.md 表 C・§1.8・§1.9・§2.3
import { Hono } from 'hono'
import { z } from 'zod'
import { reconcileStatements } from '../domain/reconcile'
import { parseStatementCsv, STATEMENT_PAYMENT_METHOD, type ParsedRow } from '../domain/statement-csv'
import { reviewItems } from './review'
import { jstDate, nowIso } from '../time'
import type { AppEnv } from '../types'
import { expectedSchema } from '../../shared/contracts/inputs'
import { chargesOfBillingMonth, insertCharge } from '../db/card_charges'
import { insertExpense } from '../db/expenses'
import { insertItem } from '../db/items'
import { importDestinations, importedMonths } from '../db/reads/statements'
import { all, first, run, type Write } from '../db/run'
import { insertImport } from '../db/statement_imports'

const MAX_FILE_BYTES = 1024 * 1024

const keyOf = (billingMonth: string, r: Pick<ParsedRow, 'usedOn' | 'merchant' | 'cardUser' | 'amountCell' | 'ordinal'>) =>
  JSON.stringify([billingMonth, r.usedOn, r.merchant, r.cardUser, r.amountCell, r.ordinal])

/** フォームの期待値。両方とも無ければ null、片方だけ・整数でない・型に外れるなら 'invalid'(表 C の前の要求の形の検査)。 */
function expectedOf(form: FormData): z.infer<typeof expectedSchema> | null | 'invalid' {
  const rows = form.get('expectedRows')
  const total = form.get('expectedTotal')
  if (rows === null && total === null) return null
  if (typeof rows !== 'string' || typeof total !== 'string' || !/^-?\d+$/.test(rows) || !/^-?\d+$/.test(total)) return 'invalid'
  const parsed = expectedSchema.safeParse({ expectedRows: Number(rows), expectedTotal: Number(total) })
  return parsed.success ? parsed.data : 'invalid'
}

export const statements = new Hono<AppEnv>()

statements.post('/', async (c) => {
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_FILE_BYTES) return c.json({ error: 'invalid_file' }, 400)
  const expected = expectedOf(form)
  if (expected === 'invalid') return c.json({ error: 'invalid_expected' }, 400)

  const parsed = parseStatementCsv(await file.arrayBuffer(), jstDate())
  if (!parsed.ok) return c.json({ error: parsed.reason, check: parsed.check }, 422)

  const { billingMonth, rows } = parsed
  // totalAmount = 利用金額の和('-' の行は数えない)。C17: 呼び手が期待値を渡したら、書く前に突き合わせる
  const totalAmount = rows.reduce((sum, r) => sum + (r.amount ?? 0), 0)
  if (expected && (expected.expectedRows !== rows.length || expected.expectedTotal !== totalAmount)) {
    return c.json({ error: 'mismatch', check: 'C17', rowsInFile: rows.length, totalAmount }, 422)
  }

  const db = c.env.DB
  const user = c.get('user')
  const existing = await all(db, chargesOfBillingMonth(billingMonth))
  const existingByKey = new Map(
    existing.map((e) => [
      keyOf(billingMonth, { usedOn: e.used_on, merchant: e.merchant, cardUser: e.card_user, amountCell: e.amount_cell, ordinal: e.ordinal }),
      e,
    ]),
  )

  const fileKeys = new Set(rows.map((r) => keyOf(billingMonth, r)))
  const newRows: ParsedRow[] = []
  let changed = 0
  for (const r of rows) {
    const e = existingByKey.get(keyOf(billingMonth, r))
    if (!e) newRows.push(r) // C12〜C15
    else if (e.payment_type !== r.paymentType || e.fee !== r.fee) changed += 1 // C11
    // C10: 同じなら飛ばす
  }
  const missing = [...existingByKey.keys()].filter((k) => !fileKeys.has(k)).length // C16

  const now = nowIso()
  const importKey = `import-${crypto.randomUUID()}`
  const writes: Write[] = [
    insertImport({
      key: importKey,
      billingMonth,
      importedBy: user.id,
      at: now,
      rowsInFile: rows.length,
      rowsNew: newRows.length,
      rowsChanged: changed,
      rowsMissing: missing,
    }),
  ]
  for (const r of newRows) writes.push(insertCharge(importKey, { ...r, billingMonth }))

  // 額が '-' の行は表 A-1 に掛けない(C12・C13)
  const priced = newRows.filter((r) => r.amount !== null)
  const matching = await reconcileStatements(
    c.env,
    priced.map((r) => r.usedOn),
    {
      newRows: priced.map((r, i) => ({
        id: -(i + 1),
        usedOn: r.usedOn,
        amount: r.amount!,
        statementExpenseId: null,
        key: { ...r, billingMonth },
        importedBy: user.id,
      })),
    },
  )
  // 手数料の支出(C13・C15): 日付 = 請求月の 1 日、商品カテゴリ = 表 F。突き合わせ(表 A-1)が明細データを紐づけた後に決めるので、突き合わせの後に積む
  const fees: Write[] = []
  for (const r of newRows.filter((x) => x.fee !== 0)) {
    const key = { ...r, billingMonth }
    const feeKey = `stmt-fee-${crypto.randomUUID()}`
    fees.push(
      insertExpense(
        {
          origin: 'statement_fee',
          key: feeKey,
          receiptId: null,
          feeCharge: key,
          recurringId: null,
          spentOn: `${billingMonth}-01`,
          storeName: r.merchant,
          paymentMethod: STATEMENT_PAYMENT_METHOD,
          registeredBy: user.id,
        },
        { kind: 'none' },
        now,
      ),
      // 商品カテゴリは渡さず、表 F で推定させる(元の明細データの支出は同じ batch の突き合わせが紐づけた後に決まる)
      insertItem(feeKey, { position: 1, name: null, categoryId: null, feeCharge: key, taxRate: null, baseAmount: r.fee, amount: r.fee, stockItemId: null, stockQuantity: null }),
    )
  }
  try {
    await run(db, ...writes, ...matching, ...fees)
  } catch (e) {
    // 同じ請求月を 2 人が同時に取り込んだ(行の鍵がぶつかった)。何も書かれていないので、やり直せば取り込み済みとして扱われる
    if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) return c.json({ error: 'conflict' }, 409)
    throw e
  }
  // 画面の結果(データと照合 §4.10): 今回入れた行の行き先と、取り込んだ後の確かめることの数
  const [dest, items] = await Promise.all([
    first(db, importDestinations(importKey)),
    reviewItems(db, Number(c.env.MATCH_WINDOW_DAYS)),
  ])
  return c.json(
    {
      billingMonth,
      rowsInFile: rows.length,
      totalAmount,
      rowsNew: newRows.length,
      rowsChanged: changed,
      rowsMissing: missing,
      linkedToPerson: dest?.person ?? 0,
      statementExpenses: dest?.statement ?? 0,
      reviewCount: items.length,
    },
    201,
  )
})

// 取り込み済みの請求月(データと照合 §4.10)
statements.get('/', async (c) => {
  const results = await all(c.env.DB, importedMonths())
  return c.json({ imports: results.map((r) => ({ billingMonth: r.billing_month, rows: r.rows, lastImportedAt: r.last })) })
})
