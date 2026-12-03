// 口と画面の契約の対応表(基盤 §8.1)。鍵は「メソッド + パス」(パスの中の値は :名前)。
// Worker の全部のルートを載せ(中間の処理の use は除く)、成功の応答の種類を持たせる。
// 画面は型だけを読む(import type)。値(zod)を読むのは Worker とテスト(画面の束に zod を入れない)
import { z } from 'zod'
import {
  aiErrorKind,
  itemCategoryAmount,
  itemCategoryTotal,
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
  paidFromOption,
  walletName,
  readDisplay,
  receiptDetail,
  reviewStatementRow,
  reviewExpense,
  account,
  savingsMonth,
  systemRole,
} from './common'
import * as input from './inputs'
import { TODO_CATEGORIES } from '../todos'

/** 成功の応答の種類。json = 体を schema に通す / empty = 中身なし(204)/ body = JSON でない本体 / jsonRpc = 形は MCP の SDK が決める / websocket = 101 で WebSocket に切り替える */
type ResponseSpec =
  | { kind: 'json'; schema: z.ZodType }
  | { kind: 'empty' }
  | { kind: 'body'; contentType: string }
  | { kind: 'jsonRpc' }
  | { kind: 'websocket' }

/**
 * FormData の欄の種類: text = 文字 1 つ / text? = 省ける文字 1 つ / file = ファイル 1 つ / files = ファイルの並び(同じ名前で足す)。
 * 欄の名前と種類は契約のバージョンの hash に入る(test/version-hash.test.ts)。画面と MCP は shared/form.ts の formBody で作り、Worker は worker/http/form.ts の readForm で読む
 */
export type FormFieldKind = 'text' | 'text?' | 'file' | 'files'

/** query = 問い合わせの値 / body = JSON の体 / form = 体が FormData(写真・明細のファイル)の欄 */
type Contract = { query?: z.ZodType; body?: z.ZodType; form?: Record<string, FormFieldKind>; response: ResponseSpec }

const json = <S extends z.ZodType>(schema: S) => ({ kind: 'json', schema }) as const
const empty = { kind: 'empty' } as const

/** 振込の画面の立て替えの一覧の 1 行(表 TR) */
const contributionAdvance = z.strictObject({ expenseId: int, occurredOn: isoDate, storeName: z.string(), amount: int })
// 特別費の上乗せ 1 件(表 TX。amount = 支出の特別費の額・share = その人の分)
const contributionExtra = z.strictObject({ expenseId: int, occurredOn: isoDate, storeName: z.string(), amount: int, share: int })
/** 家族の ToDo の 1 件(要求.md「家族の ToDo」)。notify = 通知の宛先・時刻・送ったか(通知しないなら null) */
const todoRow = z.strictObject({
  id: int,
  title: z.string(),
  category: z.enum(TODO_CATEGORIES),
  dueOn: isoDate.nullable(),
  priority: z.boolean(),
  createdAt: isoTime,
  doneAt: isoTime.nullable(),
  notify: z.strictObject({ to: z.array(int), at: isoTime, sent: z.boolean() }).nullable(),
})
/** 家族の 1 人(ToDo の通知の宛先を選ぶ。canNotify = 通知を受け取れる端末がある) */
const todoMember = z.strictObject({ id: int, name: z.string(), isMe: z.boolean(), canNotify: z.boolean() })
const itemCategoryRow = z.strictObject({ id: int, name: z.string(), kind: z.string(), retired: z.boolean(), systemRole })

export const contracts = {
  'GET /api/me': { response: json(z.strictObject({ id: int, email: z.string(), displayName: z.string() })) },
  'POST /api/mcp': { response: { kind: 'jsonRpc' } },

  'GET /api/home': {
    query: input.monthQuery,
    response: json(
      z.strictObject({
        month: isoMonth,
        itemCategories: z.array(itemCategoryAmount),
        draftCount: int,
        reviewCount: int,
        // 口座の内訳(表 AB)。今月を見ているときだけ。残高の更新が無ければ null(AB1)。今月でない月も null
        account: account.nullable(),
        stockSoon: z.array(z.strictObject({ id: int, name: z.string(), quantity: int, forecast: forecast.nullable() })),
        // 家族の ToDo(まだのものと、完了から 24 時間未満のもの = 見た目.md 表 TF。並びは画面が表 TO で決める)と家族
        todos: z.array(todoRow),
        members: z.array(todoMember),
      }),
    ),
  },
  // 開いている画面へ「ToDo が変わった」を送る WebSocket(101。送るのは文字 'todos' だけ = 画面はホームを読み直す)
  'GET /api/live': { response: { kind: 'websocket' } },
  'POST /api/todos': { body: input.createTodoBody, response: json(idOnly) },
  'PATCH /api/todos/:id': { body: input.updateTodoBody, response: json(idOnly) },
  'PUT /api/todos/:id/done': { body: input.todoDoneBody, response: json(idOnly) },
  'DELETE /api/todos/:id': { response: empty },
  'POST /api/account/balance': { body: input.accountBalanceBody, response: json(ok) },
  'GET /api/expense-form': {
    query: input.expenseFormQuery,
    response: json(
      z.strictObject({
        itemCategories: z.array(itemCategoryRow),
        paymentMethods: z.array(z.strictObject({ code: z.string(), label: z.string(), cardCompatible: z.boolean() })),
        paidFrom: z.array(paidFromOption),
        wallets: z.array(walletName),
        stockItems: z.array(z.strictObject({ id: int, name: z.string(), retired: z.boolean() })),
        receipt: receiptDetail.nullable(),
        expense: expenseDetail.nullable(),
      }),
    ),
  },

  'GET /api/expenses': {
    query: input.monthQuery,
    response: json(
      z.strictObject({
        expenses: z.array(z.strictObject({ ...expenseRowShape, itemCategoryIds: z.array(int) })),
        itemCategories: z.array(itemCategoryRow),
        paymentMethods: z.array(z.strictObject({ code: z.string(), label: z.string(), statementExpected: z.boolean() })),
        wallets: z.array(walletName),
      }),
    ),
  },
  'GET /api/expenses/:id': { response: json(expenseDetail) },
  // 201 = 作った / 200 = 同じ clientRequestId の送り直し(作った時の版を返す)
  'POST /api/expenses': { body: input.createBody, response: json(z.union([idOnly, z.strictObject({ id: int, reused: z.literal(true), updatedAt: isoTime })])) },
  'PUT /api/expenses/:id': { body: input.expenseBody, response: json(idOnly) },
  'PATCH /api/expenses/:id/items/:position': { body: input.itemCategoryBody, response: json(z.strictObject({ id: int, updatedAt: isoTime })) },
  'DELETE /api/expenses/:id': { query: input.deleteExpenseQuery, response: empty },

  'GET /api/payment-methods': { response: json(z.strictObject({ paymentMethods: z.array(codeLabel), paidFrom: z.array(paidFromOption) })) },
  'GET /api/item-categories': {
    response: json(
      z.strictObject({
        itemCategories: z.array(z.strictObject({ id: int, name: z.string(), sortOrder: int, kind: z.string(), retired: z.boolean(), systemRole })),
      }),
    ),
  },
  'POST /api/item-categories': { body: input.createItemCategoryBody, response: json(idOnly) },
  'PUT /api/item-categories/order': { body: input.itemCategoryOrderBody, response: json(z.strictObject({ ids: z.array(int) })) },
  'PATCH /api/item-categories/:id': { body: input.updateItemCategoryBody, response: json(idOnly) },
  'GET /api/prefs': {
    query: input.monthQuery,
    response: json(z.strictObject({ month: isoMonth, itemCategories: z.array(z.strictObject({ ...itemCategoryRow.shape, carriesOver: z.boolean(), budget: int.nullable(), budgetFrom: isoMonth.nullable() })) })),
  },
  'PUT /api/budgets': { body: input.budgetBody, response: json(ok) },
  'GET /api/summary': { query: input.monthQuery, response: json(z.strictObject({ month: isoMonth, itemCategories: z.array(itemCategoryAmount) })) },
  'GET /api/summary/totals': {
    query: input.totalsQuery,
    response: json(z.strictObject({ year: int.nullable(), firstYear: int.nullable(), itemCategories: z.array(itemCategoryTotal) })),
  },
  'GET /api/summary/trend': {
    query: input.trendQuery,
    response: json(
      z.strictObject({
        from: isoMonth,
        to: isoMonth,
        points: z.array(z.strictObject({ month: isoMonth, itemCategoryId: int, kind: z.string(), amount: int })),
        lastMonth: z.array(itemCategoryAmount),
        itemCategories: z.array(z.strictObject({ id: int, name: z.string(), kind: z.string() })),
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
  'POST /api/stock': { body: input.createStockBody, response: json(idOnly) },
  'PATCH /api/stock/:id': { body: input.updateStockBody, response: json(idOnly) },
  'POST /api/stock/:id/use': { response: json(moveId) },
  'POST /api/stock/:id/count': { body: input.stockCountBody, response: json(moveId) },
  'DELETE /api/stock/:id/moves/:moveId': { response: empty },

  'GET /api/push/key': { response: json(z.strictObject({ publicKey: z.string() })) },
  'PUT /api/push/subscriptions': { body: input.subscriptionBody, response: json(ok) },
  'DELETE /api/push/subscriptions': { body: input.unsubscribeBody, response: empty },

  'GET /api/recurring': {
    response: json(
      z.strictObject({
        items: z.array(
          z.strictObject({
            id: int,
            name: z.string(),
            itemCategoryId: int,
            amount: int,
            paymentMethod: z.string(),
            fromAssetId: int.nullable(),
            dayOfMonth: int,
            nextOn: isoDate,
            updatedAt: isoTime,
          }),
        ),
        itemCategories: z.array(z.strictObject({ id: int, name: z.string() })),
        paymentMethods: z.array(codeLabel),
        paidFrom: z.array(paidFromOption),
        wallets: z.array(walletName),
        today: isoDate,
      }),
    ),
  },
  // 201 = 作った / 200 = 同じ clientRequestId の送り直し
  'POST /api/recurring': { body: input.createRecurringBody, response: json(z.union([idOnly, z.strictObject({ id: int, reused: z.literal(true) })])) },
  'PUT /api/recurring/:id': { body: input.updateRecurringBody, response: json(idOnly) },
  'DELETE /api/recurring/:id': { response: empty },

  // 振込の画面(§4.15・表 TR・表 TD)
  'GET /api/contributions': {
    response: json(
      z.strictObject({
        // 結婚資金の月の額の履歴(新しい月の順。§1.22)
        weddingFund: z.array(z.strictObject({ fromMonth: isoMonth, amount: int.nullable() })),
        emergencyFund: int,
        members: z.array(
          z.strictObject({
            userId: int,
            name: z.string(),
            // 次の月に効く負担額(§1.20)。NULL の人(表 TR の 1 行)は next も null
            contribution: int.nullable(),
            // 負担額の履歴(新しい月の順。負担額の画面 §4.16)
            amounts: z.array(z.strictObject({ fromMonth: isoMonth, amount: int.nullable() })),
            next: z
              .strictObject({
                month: isoMonth,
                amount: int,
                carried: int,
                advanceChange: int,
                extraChange: int,
                advances: z.array(contributionAdvance),
                extras: z.array(contributionExtra),
              })
              .nullable(),
            // 記録(新しい月の順)と、記録したときの内訳(表 TR の「記録の内訳」。expected は負もある)
            payments: z.array(
              z.strictObject({
                month: isoMonth,
                due: int,
                paid: int,
                createdAt: isoTime,
                carried: int,
                advanceChange: int,
                extraChange: int,
                expected: int,
                advances: z.array(contributionAdvance),
                extras: z.array(contributionExtra),
              }),
            ),
          }),
        ),
      }),
    ),
  },
  'PUT /api/contributions/:userId': { body: input.contributionBody, response: json(ok) },
  // 結婚資金の月の額(世帯で 1 つ。§1.22。負担額の画面で入れる)
  'PUT /api/contributions/wedding-fund': { body: input.weddingFundBody, response: json(ok) },
  'PUT /api/contributions/emergency-fund': { body: input.emergencyFundBody, response: json(ok) },
  // firstRecord = その人のその月分の初めての記録(表 CB。画面がお祝いを出す)
  'POST /api/contributions/:userId/payments': { body: input.contributionPaymentBody, response: json(z.strictObject({ ok: z.literal(true), firstRecord: z.boolean() })) },
  // 振込のお祝いの写真(表 CB。R2 に無ければ 404)
  'GET /api/celebration/photo': { response: { kind: 'body', contentType: 'image/webp' } },
  'DELETE /api/contributions/:userId/payments/:month': { query: input.contributionPaymentDeleteQuery, response: empty },

  'GET /api/review': {
    response: json(
      z.strictObject({
        items: z.array(
          z.discriminatedUnion('type', [
            z.strictObject({ type: z.literal('row_candidates'), statementRow: reviewStatementRow, candidates: z.array(reviewExpense) }),
            z.strictObject({ type: z.literal('merge_candidates'), expense: reviewExpense, statementRows: z.array(reviewStatementRow) }),
            z.strictObject({ type: z.literal('no_statement'), expense: reviewExpense, duplicateSuspects: z.array(reviewStatementRow) }),
            z.strictObject({ type: z.literal('diff'), expense: reviewExpense, diff: int, statementRows: z.array(reviewStatementRow) }),
          ]),
        ),
        paymentMethods: z.array(codeLabel),
      }),
    ),
  },
  // ?statementRow= なら支出の候補、?expense= なら明細データの候補(どちらか一方)
  'GET /api/review/search': {
    query: input.reviewSearchQuery,
    response: json(z.union([z.strictObject({ expenses: z.array(reviewExpense) }), z.strictObject({ statementRows: z.array(reviewStatementRow) })])),
  },
  'POST /api/review/link': { body: input.reviewPairBody, response: json(ok) },
  'POST /api/review/reject': { body: input.reviewPairBody, response: json(ok) },
  'POST /api/review/none': { body: input.reviewNoneBody, response: json(ok) },
  'POST /api/review/ack-no-statement': { body: input.reviewAckNoStatementBody, response: json(ok) },
  'POST /api/review/ack-diff': { body: input.reviewAckDiffBody, response: json(ok) },

  // 201 = 新しいレシート / 200 = 同じ clientRequestId の送り直し
  'POST /api/receipts': { form: { clientRequestId: 'text', images: 'files' }, response: json(idOnly) },
  'GET /api/receipts': {
    response: json(
      z.strictObject({
        drafts: z.array(
          z.strictObject({
            id: int,
            uploadedAt: isoTime,
            read: readDisplay,
            errorKind: aiErrorKind.nullable(),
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
    // 期待の行数・合計額は外の AI のツールだけが渡す(表 C の C17)
    form: { file: 'file', expectedRows: 'text?', expectedTotal: 'text?' },
    response: json(
      z.strictObject({
        billingMonth: isoMonth,
        rowsInFile: int,
        totalAmount: int,
        rowsNew: int,
        rowsChanged: int,
        rowsMissing: int,
        linkedToPerson: int,
        unregisteredExpenses: int,
        reviewCount: int,
      }),
    ),
  },
  'GET /api/statements': { response: json(z.strictObject({ imports: z.array(z.strictObject({ billingMonth: isoMonth, rows: int, lastImportedAt: isoTime })) })) },
} satisfies Record<string, Contract>

export type ContractKey = keyof typeof contracts

type C<K extends ContractKey> = (typeof contracts)[K]

/** 鍵のメソッドとパス */
export type MethodOf<K extends ContractKey> = K extends `${infer M} ${string}` ? M : never
export type PathOf<K extends ContractKey> = K extends `${string} ${infer P}` ? P : never
/** パスの中の値の名前(:id など) */
type PathParamNames<P extends string> = P extends `${string}:${infer N}/${infer R}` ? N | PathParamNames<`/${R}`> : P extends `${string}:${infer N}` ? N : never

/** 呼ぶときの params = パスの中の値と問い合わせの値 */
export type Params<K extends ContractKey> = { [N in PathParamNames<PathOf<K>>]: string | number } & (C<K> extends { query: infer S extends z.ZodType } ? z.input<S> : unknown)
/** 呼ぶときの体(JSON の体・FormData・無し) */
export type Body<K extends ContractKey> = C<K> extends { body: infer S extends z.ZodType } ? z.input<S> : C<K> extends { form: object } ? FormBody<K> : undefined

/** 体が FormData の API */
export type FormKey = { [K in ContractKey]: C<K> extends { form: object } ? K : never }[ContractKey]
type FormSpecOf<K extends FormKey> = C<K>['form']
type FieldValue<T> = T extends 'text' | 'text?' ? string : T extends 'file' ? File : File[]
/** 契約の欄の値(省ける欄は省ける) */
export type FormFields<K extends FormKey> = { [N in keyof FormSpecOf<K> as FormSpecOf<K>[N] extends 'text?' ? never : N]: FieldValue<FormSpecOf<K>[N]> } & {
  [N in keyof FormSpecOf<K> as FormSpecOf<K>[N] extends 'text?' ? N : never]?: string
}
/** 契約の欄から作った FormData(shared/form.ts の formBody だけが作る = 欄の名前を契約に縛る) */
export type FormBody<K extends ContractKey> = FormData & { readonly __formOf: K }
/** Worker が読む欄の値(text・file は 1 つ = 無ければ null、files は並び。値の検査は API の側がする) */
export type FormRead<K extends FormKey> = { [N in keyof FormSpecOf<K>]: FormSpecOf<K>[N] extends 'files' ? (string | File)[] : string | File | null }

/** 口の成功の応答の型(JSON でない口は undefined) */
export type Res<K extends ContractKey> = (typeof contracts)[K]['response'] extends { kind: 'json'; schema: infer S extends z.ZodType } ? z.infer<S> : undefined

