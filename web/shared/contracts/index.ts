// 口と画面の契約の対応表(基盤 §8.1)。鍵は「メソッド + パス」(パスの中の値は :名前)。
// Worker の全部のルートを載せ(中間の処理の use は除く)、成功の応答の種類を持たせる。
// 画面は型だけを読む(import type)。値(zod)を読むのは Worker とテスト(画面の束に zod を入れない)
import { z } from 'zod'
import {
  categoryAmount,
  categoryTotal,
  codeLabel,
  expenseDetail,
  expenseRowShape,
  forecast,
  idOnly,
  int,
  isoDate,
  isoMonth,
  isoTime,
  moveId,
  ok,
  readDisplay,
  receiptDetail,
  reviewCharge,
  reviewExpense,
  savings,
  savingsMonth,
  systemRole,
} from './common'

/** 成功の応答の種類。json = 体を schema に通す / empty = 中身なし(204)/ body = JSON でない本体 / jsonRpc = 形は MCP の SDK が決める */
type ResponseSpec =
  | { kind: 'json'; schema: z.ZodType }
  | { kind: 'empty' }
  | { kind: 'body'; contentType: string }
  | { kind: 'jsonRpc' }

const json = <S extends z.ZodType>(schema: S) => ({ kind: 'json', schema }) as const
const empty = { kind: 'empty' } as const

const categoryRow = z.strictObject({ id: int, name: z.string(), kind: z.string(), retired: z.boolean(), systemRole })

export const contracts = {
  'GET /api/me': { response: json(z.strictObject({ id: int, email: z.string(), displayName: z.string() })) },
  'POST /api/mcp': { response: { kind: 'jsonRpc' } },

  'GET /api/home': {
    response: json(
      z.strictObject({
        month: isoMonth,
        categories: z.array(categoryAmount),
        draftCount: int,
        reviewCount: int,
        savings: savings.nullable(),
        stockSoon: z.array(z.strictObject({ id: int, name: z.string(), quantity: int, forecast: forecast.nullable() })),
      }),
    ),
  },
  'GET /api/expense-form': {
    response: json(
      z.strictObject({
        categories: z.array(categoryRow),
        paymentMethods: z.array(z.strictObject({ code: z.string(), label: z.string(), cardCompatible: z.boolean() })),
        stockItems: z.array(z.strictObject({ id: int, name: z.string(), retired: z.boolean() })),
        receipt: receiptDetail.nullable(),
        expense: expenseDetail.nullable(),
      }),
    ),
  },

  'GET /api/expenses': {
    response: json(
      z.strictObject({
        expenses: z.array(z.strictObject({ ...expenseRowShape, categoryIds: z.array(int) })),
        categories: z.array(categoryRow),
        paymentMethods: z.array(z.strictObject({ code: z.string(), label: z.string(), statementExpected: z.boolean() })),
      }),
    ),
  },
  'GET /api/expenses/:id': { response: json(expenseDetail) },
  // 201 = 作った / 200 = 同じ clientRequestId の送り直し(作った時の版を返す)
  'POST /api/expenses': { response: json(z.union([idOnly, z.strictObject({ id: int, reused: z.literal(true), updatedAt: isoTime })])) },
  'PUT /api/expenses/:id': { response: json(idOnly) },
  'PATCH /api/expenses/:id/items/:position': { response: json(idOnly) },
  'DELETE /api/expenses/:id': { response: empty },

  'GET /api/payment-methods': { response: json(z.strictObject({ paymentMethods: z.array(codeLabel) })) },
  'GET /api/categories': {
    response: json(
      z.strictObject({
        categories: z.array(z.strictObject({ id: int, name: z.string(), sortOrder: int, kind: z.string(), retired: z.boolean(), systemRole })),
      }),
    ),
  },
  'POST /api/categories': { response: json(idOnly) },
  'PUT /api/categories/order': { response: json(z.strictObject({ ids: z.array(int) })) },
  'PATCH /api/categories/:id': { response: json(idOnly) },
  'GET /api/prefs': {
    response: json(z.strictObject({ month: isoMonth, categories: z.array(z.strictObject({ ...categoryRow.shape, budget: int.nullable() })) })),
  },
  'PUT /api/budgets': { response: json(ok) },
  'GET /api/summary': { response: json(z.strictObject({ month: isoMonth, categories: z.array(categoryAmount) })) },
  'GET /api/summary/totals': {
    response: json(z.strictObject({ year: int.nullable(), firstYear: int.nullable(), categories: z.array(categoryTotal) })),
  },
  'GET /api/summary/trend': {
    response: json(
      z.strictObject({
        from: isoMonth,
        to: isoMonth,
        points: z.array(z.strictObject({ month: isoMonth, categoryId: int, kind: z.string(), amount: int })),
        lastMonth: z.array(categoryAmount),
        categories: z.array(z.strictObject({ id: int, name: z.string(), kind: z.string() })),
        savings: z.array(savingsMonth),
        savingsTotal: int,
      }),
    ),
  },

  'GET /api/stock': {
    response: json(
      z.strictObject({
        items: z.array(
          z.strictObject({
            id: int,
            name: z.string(),
            notifyDays: int,
            retired: z.boolean(),
            quantity: int,
            state: z.enum(['soon', 'ok']).nullable(),
            forecast: forecast.nullable(),
            undoableMoveId: int.nullable(),
          }),
        ),
      }),
    ),
  },
  'POST /api/stock': { response: json(idOnly) },
  'PATCH /api/stock/:id': { response: json(idOnly) },
  'POST /api/stock/:id/use': { response: json(moveId) },
  'POST /api/stock/:id/count': { response: json(moveId) },
  'DELETE /api/stock/:id/moves/:moveId': { response: empty },

  'GET /api/push/key': { response: json(z.strictObject({ publicKey: z.string() })) },
  'PUT /api/push/subscriptions': { response: json(ok) },
  'DELETE /api/push/subscriptions': { response: empty },

  'GET /api/recurring': {
    response: json(
      z.strictObject({
        items: z.array(
          z.strictObject({ id: int, name: z.string(), categoryId: int, amount: int, paymentMethod: z.string(), dayOfMonth: int, nextOn: isoDate }),
        ),
        categories: z.array(z.strictObject({ id: int, name: z.string() })),
        paymentMethods: z.array(codeLabel),
        today: isoDate,
      }),
    ),
  },
  // 201 = 作った / 200 = 同じ clientRequestId の送り直し
  'POST /api/recurring': { response: json(z.union([idOnly, z.strictObject({ id: int, reused: z.literal(true) })])) },
  'PUT /api/recurring/:id': { response: json(idOnly) },
  'DELETE /api/recurring/:id': { response: empty },

  'GET /api/review': {
    response: json(
      z.strictObject({
        items: z.array(
          z.discriminatedUnion('type', [
            z.strictObject({ type: z.literal('row_candidates'), charge: reviewCharge, candidates: z.array(reviewExpense) }),
            z.strictObject({ type: z.literal('merge_candidates'), expense: reviewExpense, charges: z.array(reviewCharge) }),
            z.strictObject({ type: z.literal('no_statement'), expense: reviewExpense, duplicateSuspects: z.array(reviewCharge) }),
            z.strictObject({ type: z.literal('diff'), expense: reviewExpense, diff: int, charges: z.array(reviewCharge) }),
          ]),
        ),
        paymentMethods: z.array(codeLabel),
      }),
    ),
  },
  // ?charge= なら支出の候補、?expense= なら明細データの行の候補(どちらか一方)
  'GET /api/review/search': {
    response: json(z.union([z.strictObject({ expenses: z.array(reviewExpense) }), z.strictObject({ charges: z.array(reviewCharge) })])),
  },
  'POST /api/review/link': { response: json(ok) },
  'POST /api/review/reject': { response: json(ok) },
  'POST /api/review/none': { response: json(ok) },
  'POST /api/review/ack-no-statement': { response: json(ok) },
  'POST /api/review/ack-diff': { response: json(ok) },

  // 201 = 新しいレシート / 200 = 同じ clientRequestId の送り直し
  'POST /api/receipts': { response: json(idOnly) },
  'GET /api/receipts': {
    response: json(
      z.strictObject({
        drafts: z.array(
          z.strictObject({
            id: int,
            uploadedAt: isoTime,
            read: readDisplay,
            errorKind: z.string().nullable(),
            storeName: z.string().nullable(),
            printedTotal: int.nullable(),
            imageCount: int,
          }),
        ),
      }),
    ),
  },
  'GET /api/receipts/:id': { response: json(receiptDetail) },
  'GET /api/receipts/:id/images/:position': { response: { kind: 'body', contentType: 'image/jpeg' } },
  'POST /api/receipts/:id/read': { response: json(receiptDetail) },
  'DELETE /api/receipts/:id': { response: empty },

  'POST /api/statements': {
    response: json(
      z.strictObject({
        billingMonth: isoMonth,
        rowsInFile: int,
        totalAmount: int,
        rowsNew: int,
        rowsChanged: int,
        rowsMissing: int,
        linkedToPerson: int,
        statementExpenses: int,
        reviewCount: int,
      }),
    ),
  },
  'GET /api/statements': { response: json(z.strictObject({ imports: z.array(z.strictObject({ billingMonth: isoMonth, rows: int, lastImportedAt: isoTime })) })) },
} satisfies Record<string, { response: ResponseSpec }>

export type ContractKey = keyof typeof contracts

/** 口の成功の応答の型(JSON でない口は undefined) */
export type Res<K extends ContractKey> = (typeof contracts)[K]['response'] extends { kind: 'json'; schema: infer S extends z.ZodType } ? z.infer<S> : undefined

