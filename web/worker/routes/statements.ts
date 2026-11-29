// 明細の取り込みの口。正本: docs/設計/データと照合.md 表 C・§1.8・§1.9・§2.3
import { SERVER_KEY } from '../../shared/server-keys'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { reconcileStatements, retryOnStaleAutoLink, matchWindowDays } from '../services/reconcile'
import { changed } from '../http/refused'
import { parseStatementCsv, rowKeyOf, STATEMENT_PAYMENT_METHOD, STATEMENT_SOURCE } from '../domain/statement-csv'
import { reviewItems } from '../services/review'
import { jstDate, nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { expectedSchema } from '../../shared/contracts/inputs'
import { insertStatementRow, rowsOfBillingMonth } from '../db/statement_rows'
import { insertExpense } from '../db/entries'
import { insertItem } from '../db/items'
import { importDestinations, importedMonths } from '../db/reads/statements'
import { all, run, transactOk, type Write } from '../db/run'
import { readForm } from '../http/form'
import { insertImport } from '../db/statement_imports'

const MAX_FILE_BYTES = 1024 * 1024


/** フォームの期待値。両方とも無ければ null、片方だけ・整数でない・型に外れるなら 'invalid'(表 C の前の要求の形の検査)。 */
function expectedOf(rows: string | File | null, total: string | File | null): z.infer<typeof expectedSchema> | null | 'invalid' {
  if (rows === null && total === null) return null
  if (typeof rows !== 'string' || typeof total !== 'string' || !/^-?\d+$/.test(rows) || !/^-?\d+$/.test(total)) return 'invalid'
  const parsed = expectedSchema.safeParse({ expectedRows: Number(rows), expectedTotal: Number(total) })
  return parsed.success ? parsed.data : 'invalid'
}

export const statements = new Hono<AppEnv>()

// 取り込み。自動の紐づけが読んだ後の変化で断られたら 1 回やり直す(表 VR の VR22・VR23)
statements.post('/', (c) => retryOnStaleAutoLink(() => importStatement(c), () => changed(c)))
async function importStatement(c: Context<AppEnv>) {
  const { file, expectedRows, expectedTotal } = readForm('POST /api/statements', await c.req.formData())
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_FILE_BYTES) return c.json({ error: 'invalid_file' }, 400)
  const expected = expectedOf(expectedRows, expectedTotal)
  if (expected === 'invalid') return c.json({ error: 'invalid_expected' }, 400)

  const parsed = parseStatementCsv(await file.arrayBuffer(), jstDate())
  if (!parsed.ok) return c.json({ error: parsed.reason, check: parsed.check }, 422)

  const { billingMonth } = parsed
  // 行ごとに明細データの自然な鍵(取り込み先と、楽天カードの変換が作る行の鍵)を 1 回だけ作って持たせる
  const rows = parsed.rows.map((r) => ({ ...r, key: { source: STATEMENT_SOURCE, rowKey: rowKeyOf(billingMonth, r) } }))
  type Row = (typeof rows)[number]
  // totalAmount = 利用金額の和('-' の行は数えない)。C17: 呼び手が期待値を渡したら、書く前に突き合わせる
  const totalAmount = rows.reduce((sum, r) => sum + (r.amount ?? 0), 0)
  if (expected && (expected.expectedRows !== rows.length || expected.expectedTotal !== totalAmount)) {
    return c.json({ error: 'mismatch', check: 'C17', rowsInFile: rows.length, totalAmount }, 422)
  }

  const db = c.var.db
  const user = c.get('user')
  const existing = await all(db, rowsOfBillingMonth(STATEMENT_SOURCE, billingMonth))
  const existingByKey = new Map(existing.map((e) => [e.row_key, e]))

  const fileKeys = new Set(rows.map((r) => r.key.rowKey))
  const newRows: Row[] = []
  let changed = 0
  for (const r of rows) {
    const e = existingByKey.get(r.key.rowKey)
    if (!e) newRows.push(r) // C12〜C15
    else if (e.payment_type !== r.paymentType || e.fee !== r.fee) changed += 1 // C11
    // C10: 同じなら飛ばす
  }
  const missing = [...existingByKey.keys()].filter((k) => !fileKeys.has(k)).length // C16

  const now = nowIso()
  const importKey = `${SERVER_KEY.import}${crypto.randomUUID()}`
  const writes: Write[] = [
    insertImport({
      key: importKey,
      source: STATEMENT_SOURCE,
      billingMonth,
      importedBy: user.id,
      at: now,
      rowsInFile: rows.length,
      rowsNew: newRows.length,
      rowsChanged: changed,
      rowsMissing: missing,
    }),
  ]
  for (const r of newRows) {
    writes.push(
      insertStatementRow(importKey, {
        key: r.key,
        occurredOn: r.occurredOn,
        description: r.description,
        direction: 'out',
        amount: r.amount,
        fee: r.fee,
        billingMonth,
        cardUser: r.cardUser,
        paymentType: r.paymentType,
        monthPaymentCell: r.monthPaymentCell,
        billedCell: r.billedCell,
      }),
    )
  }

  // 額が '-' の行は表 A-1 に掛けない(C12・C13)
  const priced = newRows.filter((r): r is typeof r & { amount: number } => r.amount !== null)
  const w = matchWindowDays(c.env)
  const matching = transactOk(db, (t) =>
    reconcileStatements(
    t,
    w,
    priced.map((r) => r.occurredOn),
    {
      newRows: priced.map((r, i) => ({
        id: -(i + 1),
        occurredOn: r.occurredOn,
        amount: r.amount,
        unregisteredExpenseId: null,
        key: r.key,
        description: r.description,
      })),
    },
  ),
  )
  // 手数料の支出(C13・C15): 日付 = 請求月の 1 日、商品カテゴリ = 表 F。突き合わせ(表 A-1)が明細データを紐づけた後に決めるので、突き合わせの後に積む
  const fees: Write[] = []
  for (const r of newRows.filter((x) => x.fee !== 0)) {
    const feeKey = `${SERVER_KEY.statementFee}${crypto.randomUUID()}`
    fees.push(
      insertExpense(
        {
          origin: 'statement_fee',
          key: feeKey,
          receiptId: null,
          feeRow: r.key,
          recurringId: null,
          occurredOn: `${billingMonth}-01`,
          storeName: r.description,
          paymentMethod: STATEMENT_PAYMENT_METHOD,
          fromAssetId: null,
          // 手数料の支出は登録者を持たない(未登録の支出と同じく明細データから作る)
          registeredBy: null,
        },
        now,
      ),
      // 商品カテゴリは渡さず、表 F で推定させる(元の明細データの支出は同じ batch の突き合わせが紐づけた後に決まる)
      insertItem(feeKey, { position: 1, name: null, itemCategoryId: null, taxRate: null, baseAmount: r.fee, amount: r.fee, stockItemId: null, stockQuantity: null }),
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
  const [dest, items] = transactOk(db, (t) => [t.first(importDestinations(importKey)), reviewItems(t, w)] as const)
  return c.json(
    {
      billingMonth,
      rowsInFile: rows.length,
      totalAmount,
      rowsNew: newRows.length,
      rowsChanged: changed,
      rowsMissing: missing,
      linkedToPerson: dest?.person ?? 0,
      unregisteredExpenses: dest?.statement ?? 0,
      reviewCount: items.length,
    },
    201,
  )
}

// 取り込み済みの請求月(データと照合 §4.10)
statements.get('/', async (c) => {
  const results = await all(c.var.db, importedMonths())
  return c.json({ imports: results.map((r) => ({ billingMonth: r.billing_month, rows: r.rows, lastImportedAt: r.last })) })
})
