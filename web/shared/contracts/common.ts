// 口の応答に何度も出る形(口と画面の契約。基盤 §8.1)。正本は Worker の実物の応答(段 2 は今の形のまま写す)
// 値の決まりかた: 決まった値は列挙にする(税率・調整の種類・読み取りの表示・支出の出どころ・読み取りの誤り)。
// 文字にするのは、値が増えることを画面が受ける作りのもの = 商品カテゴリの種類(表 M の M0)と決済方法(画面は口の一覧の label を出す)
import { isServerKey } from '../server-keys'
import { z } from 'zod'
import { ORIGIN_CODES } from '../origins'

export const int = z.number().int()
/** 利用者・外の AI が送る要求の鍵。口の鍵の前置き(shared/server-keys.ts)では始められない */
export const clientRequestId = z.string().min(1).max(100).refine((k) => !isServerKey(k), { message: 'server_key_prefix' })
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const isoMonth = z.string().regex(/^\d{4}-\d{2}$/)
/** UTC の ISO 8601(秒まで) */
export const isoTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
export const taxRate = z.union([z.literal(0), z.literal(8), z.literal(10)]).nullable()
export const adjustmentKind = z.enum(['discount', 'tax'])
export const systemRole = z.literal('uncategorized').nullable()
/** 支出の出どころ(参照の表 entry_origins。扱いは shared/origins.ts) */
export const expenseOrigin = z.enum(ORIGIN_CODES)
/** 読み取りの誤り(参照の表 ai_error_kinds と同じ値 = test/reference-codes.test.ts)。Worker と画面の型もここから取る */
export const aiErrorKind = z.enum(['invalid_output', 'quota', 'timeout', 'other'])
export type AiErrorKind = z.infer<typeof aiErrorKind>

export const idOnly = z.strictObject({ id: int })
export const ok = z.strictObject({ ok: z.literal(true) })
export const moveId = z.strictObject({ moveId: int })

export const codeLabel = z.strictObject({ code: z.string(), label: z.string() })

/** 口座の内訳(表 AB。ホームの今月だけ) */
export const account = z.strictObject({
  balance: z.strictObject({ recordedOn: isoDate, amount: int }),
  emergency: int,
  wedding: int,
  fixed: int,
  cardUnbilled: int,
  receivable: int,
  reserved: int,
  budgetRest: int,
  hesokuri: int,
  weddingShortage: int,
})
/** 在庫の見込み(表 S) */
export const forecast = z.strictObject({ paceDays: z.number(), runOutOn: isoDate, daysLeft: int })

/** 予算残の積み上げの月ごとの点(§4.13。推移の画面。shared/savings.ts の SavingsMonth) */
export const savingsMonth = z.strictObject({
  month: isoMonth,
  budget: int,
  spent: int,
  saved: int.nullable(),
  withdrawn: int,
  cumulative: int,
  estimated: z.boolean(),
})

/** 商品カテゴリごとの額。予算を返す口(ホーム・月の集計・推移の先月)の形 */
export const itemCategoryAmount = z.strictObject({ itemCategoryId: int, name: z.string(), kind: z.string(), amount: int, budget: int.nullable() })
/** 予算を返さない口(総計)の形 */
export const itemCategoryTotal = z.strictObject({ itemCategoryId: int, name: z.string(), kind: z.string(), amount: int })

/** 支払元の選択肢の 1 つ(表 PF。worker/domain/paidFrom.ts の paidFromOptions) */
export const paidFromOption = z.strictObject({ paymentMethod: z.string(), fromAssetId: int.nullable(), label: z.string() })
/** 人の財布(名前を引く) */
export const walletName = z.strictObject({ id: int, name: z.string() })

/** 支出の一覧の 1 行(routes/expenses.ts の presentRow) */
export const expenseRowShape = {
  id: int,
  origin: expenseOrigin,
  receiptId: int.nullable(),
  occurredOn: isoDate,
  storeName: z.string(),
  paymentMethod: z.string(),
  fromAssetId: int.nullable(),
  registeredBy: z.string(),
  amount: int,
  statementRowCount: int,
  diff: int.nullable(),
  updatedAt: isoTime,
  noStatementAcked: z.boolean(),
  acceptedDiff: int.nullable(),
  recurring: z.boolean(),
}

/** 支出の 1 件の詳しい形(routes/expenses.ts の expenseDetail) */
export const expenseDetail = z.strictObject({
  ...expenseRowShape,
  items: z.array(
    z.strictObject({
      position: int,
      name: z.string().nullable(),
      itemCategoryId: int,
      taxRate,
      baseAmount: int,
      amount: int,
      stockItemId: int.nullable(),
      stockQuantity: int.nullable(),
    }),
  ),
  adjustments: z.array(z.strictObject({ kind: adjustmentKind, amount: int, taxRate })),
  statementRows: z.array(z.strictObject({ id: int, billingMonth: isoMonth, occurredOn: isoDate, description: z.string(), cardUser: z.string(), amount: int })),
})

/** AI が読んだレシートの中身(worker/ai/reader.ts の receiptReadSchema を保存した形)。在庫の項目を足す前に保存した行には在庫の 2 つが無い */
export const aiRead = z.strictObject({
  storeName: z.string(),
  purchasedOn: isoDate.nullable(),
  paymentMethod: z.string(),
  items: z.array(
    z.strictObject({
      name: z.string(),
      baseAmount: int,
      taxRate,
      itemCategoryId: int,
      stockItemId: int.nullable().optional(),
      stockQuantity: int.nullable().optional(),
    }),
  ),
  adjustments: z.array(z.strictObject({ kind: adjustmentKind, amount: int, taxRate })),
  printedTotal: int.nullable(),
})

/** 読み取りの表示(表 R。routes/receipts.ts の readDisplay) */
export const readDisplay = z.enum(['reading', 'timed_out', 'read', 'failed'])

/** レシートの詳しい形(routes/receipts.ts の present) */
export const receiptDetail = z.strictObject({
  id: int,
  uploadedAt: isoTime,
  read: readDisplay,
  /** 何回目の読みか(読み直すたびに 1 増える。画面の読み直しが通ったかを見る = データと照合の表 RV) */
  attempt: int,
  errorKind: aiErrorKind.nullable(),
  result: aiRead.nullable(),
  model: z.string().nullable(),
  expenseId: int.nullable(),
  images: z.array(z.strictObject({ position: int, stored: z.boolean() })),
})

/** 要確認の明細データと支出(routes/review.ts の presentStatementRow・presentExpense) */
export const reviewStatementRow = z.strictObject({ id: int, occurredOn: isoDate, description: z.string(), cardUser: z.string(), amount: int })
export const reviewExpense = z.strictObject({ id: int, occurredOn: isoDate, storeName: z.string(), paymentMethod: z.string(), amount: int })
