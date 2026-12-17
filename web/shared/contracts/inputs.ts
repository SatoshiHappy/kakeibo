// 口の入力(問い合わせと体)の型。画面の API・Worker・外の AI の道具(worker/mcp.ts)が同じ型を使う(基盤 §8.1・§5)。
// 中身は段 2 で Worker の口から動かしたまま(検査の規則は変えない)。説明(describe)は MCP の道具の説明になるので、正本(データと照合 §1.6・§5)の定義どおりに書く
import { CONTRIBUTION_MAX } from '../contributions'
import { BALANCE_MAX } from '../account'
import { z } from 'zod'
import { isRealDate } from '../dates'
import { KIND_CODES, KIND_RULES } from '../kinds'
import { BURDEN_CODES, DEFAULT_BURDEN } from '../burdens'
import { adjustmentKind, clientRequestId, taxRate } from './common'
import { TODO_CATEGORIES, TODO_MEMO_MAX, TODO_RECIPIENTS_MAX, TODO_TITLE_MAX } from '../todos'

export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('YYYY-MM')

/** 入力の日付は本当にある日だけ(応答の日付 common.ts の isoDate は形だけを見る) */
const realDate = z.string().refine(isRealDate, { message: '本当にある日付 YYYY-MM-DD' })

/** 月を 1 つ受ける問い合わせ(ホーム・一覧・予算・月の集計) */
export const monthQuery = z.strictObject({ month })

// ---- 支出(データと照合 §1.6・§2.2・§2.3・§5)

const date = realDate.describe('YYYY-MM-DD(買った日。通販は注文日。本当にある日で、今日(日本時間)より後は不可)')

// 支払元の出る資産(表 PF): 作るときは省ける(null)。直すときは省けない(省くと黙って立て替えが外れるため)
const fromAssetIdOf = (create: boolean) => {
  const t = z
    .number()
    .int()
    .nullable()
    .describe(
      create
        ? '出る資産の id。支払元が人の財布(paymentMethod = wallet)のときはその財布の id、ほかは null'
        : '出る資産の id。支払元が人の財布(paymentMethod = wallet)のときはその財布の id、ほかは null。省けない: get_expense の値をそのまま写す(null にすると立て替えが外れる)',
    )
  return create ? t.default(null) : t
}
/**
 * 商品の入力。負担は作るときだけ省ける(省けば家計費)。直すとき(全部を置き換える PUT)は省けない: 省いた呼び手が特別費・自費・へそくりからの商品を黙って家計費に戻さないため(fromAssetId と同じ形)
 */
const itemSchemaOf = (create: boolean) => {
  const burden = z.enum(BURDEN_CODES)
  const burdenUserId = z.number().int().nullable()
  return z.strictObject({
    name: z.string().max(200).nullable().describe('品名'),
    itemCategoryId: z.number().int().describe('商品カテゴリの id(商品カテゴリの一覧の id。やめた商品カテゴリは使えない)'),
    burden: (create ? burden.default(DEFAULT_BURDEN) : burden).describe(
      `負担(誰のお金から出すか): household 家計費・personal 自費(burdenUserId の人の次の振込に全額)・savings へそくりから・extra 特別費(負担額の比で全員の次の振込に上乗せ)。${create ? '省けば household' : '直すときは省けない(get_expense の値をそのまま写す)'}`,
    ),
    burdenUserId: (create ? burdenUserId.default(null) : burdenUserId).describe('自費の人の利用者 id(list_payment_methods の people。burden = personal のときだけ。ほかは null)'),
    taxRate: taxRate.describe('商品の税率(%)。不明なら null'),
    baseAmount: z.number().int().describe('値札の額から、その商品の直下の値引き行を引いた額(円)。値引き行は単独の商品にせず真上の商品から引く。返品は負'),
  })
}
const adjustmentSchema = z.strictObject({
  kind: adjustmentKind.describe('レシート全体にかかる値引き(discount)か外税(tax)。内税・ポイントで払った分は入れない'),
  amount: z
    .number()
    .int()
    .refine((v) => v !== 0)
    .describe('レシートに印字された額(円。0 は不可)。値引きは商品と逆の符号、外税は商品と同じ符号(買い物は値引きが負・外税が正、返品のレシートは外税が負)'),
  taxRate: taxRate.describe('その率の商品だけにかかるなら率、全部の商品にかかるなら null'),
})
const expenseContentOf = (create: boolean) =>
  z.strictObject({
    occurredOn: date,
    storeName: z.string().max(200).describe('店の名前(レシートの表記。支店名があれば含める)'),
    paymentMethod: z.string().describe('支払元の決済方法のコード(支払元の一覧の paymentMethod)'),
    fromAssetId: fromAssetIdOf(create),
    items: z.array(itemSchemaOf(create)).min(1).max(200),
    adjustments: z.array(adjustmentSchema).max(20).describe('レシート全体にかかる値引き・外税。無ければ []'),
  })
/** 読んだ記録の版(updatedAt)。今の版と違えば口が 409 changed で断る(データと照合の表 VR・§4.7) */
const baseUpdatedAt = z.string().min(1)
/** 直す(PUT・MCP の update_expense)。baseUpdatedAt = 直し始めた時の支出の版(読んだ支出の updatedAt)。今の版と違えば 409 changed */
export const expenseBody = expenseContentOf(false).extend({
  baseUpdatedAt: baseUpdatedAt.describe('直し始めた時に読んだ支出の updatedAt(ほかの人が後から直していたら保存を断る)'),
})
/** 作る・直すの両方にある中身(商品と値引き・外税) */
export type ExpenseContent = z.infer<ReturnType<typeof expenseContentOf>>
/** 作る(POST・MCP の add_expense) */
export const createBody = expenseContentOf(true).extend({
  clientRequestId: clientRequestId.describe('この支出を表す一意の文字列(UUID など)。送り直すときは同じ値。recurring-・import-・stmt-fee-・stmt-purchase- で始めない(口が作る鍵の前置き)'),
  receiptId: z.number().int().nullable(),
})
/** 商品カテゴリ(と負担)だけ直す(PATCH・MCP の set_item_category)。baseUpdatedAt は直す口と同じ(表 VR の VR8) */
export const itemCategoryBody = z.strictObject({
  itemCategoryId: z.number().int().describe('商品カテゴリの id(やめた商品カテゴリは、この支出の商品にすでに付いているものだけ使える)'),
  burden: z.enum(BURDEN_CODES).optional().describe('負担(household 家計費・personal 自費・savings へそくりから・extra 特別費)。省けば今の負担のまま。送るときは burdenUserId も送る'),
  burdenUserId: z.number().int().nullable().optional().describe('自費の人の利用者 id(list_payment_methods の people。burden = personal のときだけ。ほかは null)。burden を省けば無視'),
  baseUpdatedAt: baseUpdatedAt.describe('読んだ支出の updatedAt(ほかの人が後から直していたら断る。続けて直すときは前の応答の updatedAt)'),
})
/** 消す(DELETE・MCP の delete_expense)。baseUpdatedAt は直す口と同じ(表 VR の VR3) */
export const deleteExpenseQuery = z.strictObject({ baseUpdatedAt: baseUpdatedAt.describe('読んだ支出の updatedAt(ほかの人が後から直していたら断る)') })

// ---- 入力の画面(§4.7)

const positiveId = z.coerce.number().int().positive()
export const expenseFormQuery = z.union([
  z.strictObject({ receipt: positiveId, expense: z.undefined() }),
  z.strictObject({ receipt: z.undefined(), expense: positiveId }),
  z.strictObject({ receipt: z.undefined(), expense: z.undefined() }),
])

// ---- 商品カテゴリ・予算・集計(§1.3・§1.4・§4.11)

// 種類の値は参照の表 category_kinds が正本(§1.3)。Worker が書く前に表で確かめる
export const kind = z.string().min(1).max(20).describe(`商品カテゴリの種類: ${KIND_CODES.filter((k) => KIND_RULES[k].selectable).map((k) => `${k}(${KIND_RULES[k].label})`).join('・')}`)
export const createItemCategoryBody = z.strictObject({ name: z.string().trim().min(1).max(30), kind, carriesOver: z.boolean().optional() })
export const updateItemCategoryBody = z.strictObject({
  name: z.string().trim().min(1).max(30).optional(),
  kind: kind.optional(),
  retired: z.boolean().optional(),
  carriesOver: z.boolean().optional(),
})
export const budgetBody = z.strictObject({ itemCategoryId: z.number().int(), fromMonth: month, amount: z.number().int().min(0).nullable() })
/** 総計の年(渡さなければ通算) */
export const totalsQuery = z.strictObject({ from: month, to: month })
export const trendQuery = z.strictObject({ from: month, to: month })

// ---- 通知の購読(基盤 §7)

const endpoint = z.url({ protocol: /^https$/ }).max(2000)
export const subscriptionBody = z.strictObject({
  endpoint,
  keys: z.strictObject({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
})
export const unsubscribeBody = z.strictObject({ endpoint })

// ---- 固定費入力(§1.17・§4.12)

const recurringFields = {
  name: z.string().trim().min(1).max(100),
  itemCategoryId: z.number().int(),
  /** 作る商品の負担と自費の人(表 BD。商品と同じ組の規則) */
  burdenUserId: z.number().int().nullable(),
  amount: z.number().int().min(1).max(100_000_000),
  paymentMethod: z.string().min(1),
  fromAssetId: z.number().int().nullable(),
  dayOfMonth: z.number().int().min(1).max(31),
}
// 負担は商品と同じく、作るときだけ省ける(家計費)。直す(全体を置き換える)ときは省けない
export const createRecurringBody = z.strictObject({
  clientRequestId: clientRequestId,
  ...recurringFields,
  burden: z.enum(BURDEN_CODES).default(DEFAULT_BURDEN),
  burdenUserId: recurringFields.burdenUserId.default(null),
  nextOn: realDate.nullable().default(null),
})
// baseUpdatedAt: 小窓を開いた時の登録の版。全体を置き換える直しなので、開いた後にほかの人・毎日の判定が書いていたら 409 changed(データと照合の表 VR の VR14)
export const updateRecurringBody = z.strictObject({ ...recurringFields, burden: z.enum(BURDEN_CODES), nextOn: realDate, baseUpdatedAt })

// ---- 負担額と振込の記録(§1.19・表 TD)

export const contributionBody = z.strictObject({ fromMonth: month, contribution: z.number().int().min(0).max(CONTRIBUTION_MAX).nullable() })
/** 家計の口座の今日(日本時間)の残高の更新(表 AD。§1.23) */
export const accountBalanceBody = z.strictObject({ amount: z.number().int().min(0).max(BALANCE_MAX) })
/** もしもの時のお金(§1.26。世帯で 1 つの額) */
export const emergencyFundBody = z.strictObject({ amount: z.number().int().min(0).max(CONTRIBUTION_MAX) })
export const weddingFundBody = z.strictObject({ fromMonth: month, amount: z.number().int().min(0).max(CONTRIBUTION_MAX).nullable() })
export const contributionPaymentBody = z.strictObject({ month, paid: z.number().int().min(0).max(100_000_000) })
/** 取り消す記録の版(画面が見た記録の createdAt。消して入れ直した別の記録を消さない) */
export const contributionPaymentDeleteQuery = z.strictObject({ createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) })

// ---- 要確認(§4.9・表 L)

export const reviewSearchQuery = z.union([
  z.strictObject({ statementRow: z.coerce.number().int().positive(), expense: z.undefined() }),
  z.strictObject({ statementRow: z.undefined(), expense: z.coerce.number().int().positive() }),
])
export const reviewPairBody = z.strictObject({ statementRowId: z.number().int(), expenseId: z.number().int() })
export const reviewNoneBody = z.strictObject({ statementRowId: z.number().int() })
export const reviewAckNoStatementBody = z.strictObject({ expenseId: z.number().int() })
// diff: 画面で見た差(明細 − 支出)。渡したら、今の差が同じときだけ覚える(見ていない差を確認済みにしない)
export const reviewAckDiffBody = z.strictObject({ expenseId: z.number().int(), diff: z.number().int().optional() })

// ---- 明細の取り込み(表 C)

/** 期待の行数・合計額(表 C の C17)。MCP の道具も同じ型を使う(基盤 §5)。 */
export const expectedFields = {
  expectedRows: z.number().int().min(0).describe('見出しの 1 行を除いたデータの行の数(空の行は数えない。利用金額が - の行も数える)'),
  expectedTotal: z.number().int().describe('利用金額の列(5 列目)の和。- の行は数えない。支払総額・当月請求額の列ではない'),
}
export const expectedSchema = z.strictObject(expectedFields)

// ---- 家族の ToDo(要求.md「家族の ToDo」・見た目.md §6)

const todoFields = {
  title: z.string().trim().min(1).max(TODO_TITLE_MAX).describe('やること'),
  category: z.enum(TODO_CATEGORIES).describe('カテゴリ(shop = 買い物・paper = 手続き・chore = 家事・out = おでかけ)'),
  dueOn: realDate.nullable().describe('期限 YYYY-MM-DD(無ければ null)'),
  priority: z.boolean().describe('優先の印'),
  // 空(前後の空白だけ)は書かない = null。省いてもよい(MCP・詳細の欄の前の版の体 = null)
  memo: z
    .string()
    .trim()
    .max(TODO_MEMO_MAX)
    .nullish()
    .transform((v) => (v === '' || v === undefined ? null : v))
    .describe('詳細(無ければ null)'),
}
export const createTodoBody = z.strictObject({
  ...todoFields,
  // 完了したら知らせる人(利用者の id。空 = 知らせない。省いてもよい = 空)。完了にした本人には送らない
  notifyTo: z.array(z.number().int()).max(TODO_RECIPIENTS_MAX).default([]).describe('完了したら知らせる人の利用者の id(無ければ空)'),
})
/** 直す(完了したら知らせる人は変えない = 足すときだけ) */
export const updateTodoBody = z.strictObject(todoFields)
export const todoDoneBody = z.strictObject({ done: z.boolean() })
