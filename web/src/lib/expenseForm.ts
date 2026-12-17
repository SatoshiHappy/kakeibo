// 確かめて保存の画面の計算(DOM を使わない)。正本: データと照合 §4.7・表 V・表 T・§5
import { isRealDate, jstDate } from '../../shared/dates'
import type { AiErrorKind } from '../../shared/contracts/common'
import { ORIGIN_RULES, type OriginCode } from '../../shared/origins'
import { yen } from './format'
import { defaultPaidFrom, type PaidFromOption } from './paidFrom'
import { must } from '../../shared/must'
import { DEFAULT_BURDEN, type BurdenCode } from '../../shared/burdens'

export type Rate = 0 | 8 | 10 | null
export type ItemCategory = { id: number; name: string; kind: string; retired: boolean; systemRole: string | null }
export type PaymentMethod = { code: string; label: string; cardCompatible: boolean }

export type AiRead = {
  storeName: string
  purchasedOn: string | null
  paymentMethod: string
  items: { name: string; baseAmount: number; taxRate: Rate; itemCategoryId: number }[]
  adjustments: { kind: 'discount' | 'tax'; amount: number; taxRate: Rate }[]
  printedTotal: number | null
}

/** 読めなかったときの短い札(撮るのカード)と、何をすればよいかの文(確かめて保存の上)。時間切れの表示(5 分)は種類より先に見る */
export function readFailure(read: 'timed_out' | 'failed', kind: AiErrorKind | null): { tag: string; text: string } {
  if (read === 'timed_out' || kind === 'timeout') return { tag: '読めなかった(時間切れ)', text: 'AI の読み取りが時間切れでした。' }
  switch (kind) {
    case 'quota':
      return { tag: '読めなかった(AI の上限)', text: 'AI の使える量が尽きています(月が替わると戻ります)。手で入力してください。' }
    case 'invalid_output':
      return { tag: '読めなかった', text: 'AI の答えがレシートの形になりませんでした。' }
    default:
      return { tag: '読めなかった', text: 'AI を呼べませんでした。' }
  }
}

export type ReceiptDetail = {
  id: number
  uploadedAt: string
  read: 'reading' | 'timed_out' | 'read' | 'failed'
  errorKind: AiErrorKind | null
  result: AiRead | null
  expenseId: number | null
  images: { position: number; stored: boolean }[]
}
export type ExpenseDetail = {
  id: number
  origin: OriginCode
  receiptId: number | null
  occurredOn: string
  storeName: string
  paymentMethod: string
  fromAssetId: number | null
  items: {
    position: number
    name: string | null
    itemCategoryId: number
    burden: BurdenCode
    burdenUserId: number | null
    taxRate: Rate
    baseAmount: number
    amount: number
  }[]
  adjustments: { kind: 'discount' | 'tax'; amount: number; taxRate: Rate }[]
  /** 紐づけた明細データ(差の無い自動の紐づけもここで見て外せる) */
  statementRows: { id: number; occurredOn: string; description: string; amount: number }[]
  amount: number
  /** 端末に残した入力が、この版の支出から始めたものかを見分ける(表 V の V6) */
  updatedAt: string
}
export type FormResponse = {
  itemCategories: ItemCategory[]
  paymentMethods: PaymentMethod[]
  paidFrom: PaidFromOption[]
  wallets: { id: number; name: string }[]
  /** 負担の自費の人の選択肢(表 BD) */
  people: { userId: number; name: string }[]
  receipt: ReceiptDetail | null
  expense: ExpenseDetail | null
}

/** 入力中の値。額は打ちかけ(「-」だけ等)を持てるよう文字で持つ */
/** minus = 返金の行(マイナスの支出 = 表 RF)。額の字(baseAmount)は符号を持たない。burden・burdenUserId = 負担と自費の人(表 BD) */
export type ItemDraft = { key: string; name: string; itemCategoryId: number | null; burden: BurdenCode; burdenUserId: number | null; taxRate: Rate; baseAmount: string; minus: boolean }
/** 値引き・外税の 1 行。amount は符号なしで打った額(符号は種類で決める: 値引きはマイナス・外税はプラス。2026-12-03 利用者「入り口で分けよう」= 「−」のボタンを外した) */
export type AdjustmentDraft = { key: string; kind: 'discount' | 'tax'; taxRate: Rate; amount: string }
export type ExpenseDraft = {
  clientRequestId: string
  storeName: string
  occurredOn: string
  paymentMethod: string
  /** 支払元の出る資産(人の財布のとき。表 PF) */
  fromAssetId: number | null
  items: ItemDraft[]
  adjustments: AdjustmentDraft[]
  /** 支出を直す(V6)とき、始めた支出の updated_at。端末に残した入力を戻すかの判定に使う */
  baseUpdatedAt?: string
}

/**
 * 端末に残した入力を今の形にする。段 7 の前の版が残した入力は、日付が `spentOn`・商品カテゴリが `categoryId` の名前(段 7 で口の名前に揃えた。残した入力を捨てない)。
 * 支払元を足す前(2026-11-25)の入力は出る資産を持たない(空 = 前と同じ)
 */
export function fromStoredDraft(stored: unknown): ExpenseDraft {
  const d = stored as Omit<ExpenseDraft, 'fromAssetId'> & { fromAssetId?: number | null; spentOn?: string }
  const { spentOn, ...rest } = d
  return {
    ...rest,
    fromAssetId: d.fromAssetId ?? null,
    occurredOn: d.occurredOn ?? spentOn ?? '',
    items: d.items.map((item) => {
      const { categoryId, ...it } = item as Omit<ItemDraft, 'minus' | 'burden' | 'burdenUserId'> & { categoryId?: number | null; minus?: boolean; burden?: BurdenCode; burdenUserId?: number | null }
      // 返金の印を足す前(2026-12-04)の入力は、額の字の頭の「-」で返金の行を表していた
      const minus = it.minus ?? MINUS_HEAD.test(it.baseAmount)
      // 負担を足す前(2026-12-18)の入力は家計費(表 BD の初めの値)
      return {
        ...it,
        minus,
        baseAmount: it.baseAmount.replace(MINUS_HEAD, ''),
        itemCategoryId: it.itemCategoryId !== undefined ? it.itemCategoryId : (categoryId ?? null),
        burden: it.burden ?? DEFAULT_BURDEN,
        burdenUserId: it.burdenUserId ?? null,
      }
    }),
  }
}

/** 端末に残した入力を読み、今の形にする(残っていなければ null)。形が崩れていれば拒否の Promise にする(呼ぶ側の誤りの道で受けて、読み込み中のまま止めない) */
export function loadStoredDraft(read: () => Promise<unknown>): Promise<ExpenseDraft | null> {
  return read().then((d) => (d === undefined || d === null ? null : fromStoredDraft(d)))
}

/** new の on = 一覧の日付の「＋」から開いた日(表 V の V5。2026-12-04 利用者の問いの答え「C で作る」) */
export type Mode = { kind: 'receipt'; receiptId: number } | { kind: 'new'; on?: string } | { kind: 'expense'; expenseId: number }

/** 表 V の結果(V8 = 404 は口の結果なので画面が先に見る) */
export type Start =
  | { row: 'V1' | 'V3' | 'V5' | 'V6'; draft: ExpenseDraft }
  | { row: 'V2' }
  | { row: 'V4'; to: string }
  | { row: 'V7' }

const newKey = () => crypto.randomUUID()

export const blankItem = (uncategorized: number | null): ItemDraft => ({
  key: newKey(),
  name: '',
  itemCategoryId: uncategorized,
  burden: DEFAULT_BURDEN,
  burdenUserId: null,
  taxRate: null,
  baseAmount: '',
  minus: false,
})

export const uncategorizedId = (cats: ItemCategory[]) => cats.find((c) => c.systemRole === 'uncategorized')?.id ?? null

function blank(occurredOn: string, data: FormResponse): ExpenseDraft {
  return { clientRequestId: newKey(), storeName: '', occurredOn, ...defaultPaidFrom(data.paidFrom), items: [blankItem(uncategorizedId(data.itemCategories))], adjustments: [] }
}

/**
 * 端末に残した入力を初めの値に使えるか(表 V の脚注)。支出を直す(V6)では、残した後に支出が直されていたら使わない
 * (家族やほかの端末の直しを、古い入力で上書きしないため)
 */
export function usableStored(row: Start['row'], stored: ExpenseDraft | null, expense: ExpenseDetail | null, paidFrom: PaidFromOption[]): ExpenseDraft | null {
  if (stored === null) return null
  if (row === 'V6' && stored.baseUpdatedAt !== expense?.updatedAt) return null
  // 新しい支出(V6 でない)は選べる支払元だけ(表 PF の PF5)。支払元を足す前に残した入力の決済方法(現金など)は初めの値に戻す
  if (row !== 'V6' && !paidFrom.some((o) => o.paymentMethod === stored.paymentMethod && o.fromAssetId === stored.fromAssetId)) {
    return { ...stored, ...defaultPaidFrom(paidFrom) }
  }
  return stored
}

/** 手入力の初めの日付(表 V の V5): 一覧の日付の「＋」から開いた日。無い・あり得ない日・今日より後なら今日 */
export const newEntryDate = (on: string | undefined, today: string) => (on !== undefined && isRealDate(on) && on <= today ? on : today)

/** 表 V(V8 を除く)。manual = 読み取り中に「待たずに手で入力する」を押した */
export function startOf(mode: Mode, data: FormResponse, now = new Date(), manual = false): Start {
  if (mode.kind === 'new') return { row: 'V5', draft: blank(newEntryDate(mode.on, jstDate(now)), data) }
  if (mode.kind === 'expense') {
    const e = must(data.expense, '支出の画面の応答は支出を持つ')
    if (!ORIGIN_RULES[e.origin].byPerson) return { row: 'V7' }
    return {
      row: 'V6',
      draft: {
        clientRequestId: newKey(),
        baseUpdatedAt: e.updatedAt,
        storeName: e.storeName,
        occurredOn: e.occurredOn,
        paymentMethod: e.paymentMethod,
        fromAssetId: e.fromAssetId,
        items: e.items.map((i) => itemDraftOf(i)),
        adjustments: e.adjustments.map(adjustmentDraftOf),
      },
    }
  }
  const r = must(data.receipt, 'レシートの画面の応答はレシートを持つ')
  if (r.expenseId !== null) return { row: 'V4', to: `/expenses/${r.expenseId}` }
  const uploadedOn = jstDate(new Date(r.uploadedAt))
  if (r.read === 'reading' && !manual) return { row: 'V2' }
  const read = readFieldsOf(data)
  if (read === null) return { row: 'V3', draft: blank(uploadedOn, data) }
  return {
    row: 'V1',
    // AI が読んだ決済方法は使わない(表 PF の脚注: 新しい支出はいつも楽天カード)
    draft: { clientRequestId: newKey(), ...defaultPaidFrom(data.paidFrom), ...read },
  }
}

/** AI が読んだ欄のうち入力に使うもの(店・日付・商品・値引き外税)。AI が読んだ決済方法は使わない(表 PF の脚注)ので支払元は含めない */
export type ReadFields = Pick<ExpenseDraft, 'storeName' | 'occurredOn' | 'items' | 'adjustments'>

/**
 * レシートの AI の結果から、AI が読んだ欄の入力を作る(V1 の初めの値と「自動読み取り結果に戻す」)。読めていなければ null。
 * 日付が無い・あり得ない日なら撮った日(日本時間)、使えない商品カテゴリは未分類
 */
export function readFieldsOf(data: Pick<FormResponse, 'receipt' | 'itemCategories'>): ReadFields | null {
  const r = data.receipt
  if (!r || !isRead(r) || r.result === null) return null
  const ai = r.result
  const cats = data.itemCategories
  const usable = new Set(cats.filter((c) => !c.retired).map((c) => c.id))
  const fallback = uncategorizedId(cats)
  return {
    storeName: ai.storeName,
    occurredOn: ai.purchasedOn !== null && isRealDate(ai.purchasedOn) ? ai.purchasedOn : jstDate(new Date(r.uploadedAt)),
    items:
      ai.items.length === 0
        ? [blankItem(fallback)]
        : ai.items.map((i) => itemDraftOf(i, usable.has(i.itemCategoryId) ? i.itemCategoryId : fallback)),
    adjustments: ai.adjustments.map(adjustmentDraftOf),
  }
}

/**
 * 「自動読み取り結果に戻す」を出すか(データと照合の表 RB)。出すのは、読めたレシートの確かめて保存(V1)と、
 * 読めたレシートのある支出を直す(V6)だけ。V3(読めなかった・手で入力する・入力中に読み終えて守っている間)には出さない
 */
export function canResetToRead(row: 'V1' | 'V3' | 'V5' | 'V6', receipt: FormResponse['receipt']): boolean {
  // 読めたかの判定は readFieldsOf と同じ isRead(押しても何も起きないボタンを出さない)
  return (row === 'V1' || row === 'V6') && receipt !== null && isRead(receipt)
}

/** レシートが読めて、入力に使う AI の結果がある(readFieldsOf と canResetToRead の判定の 1 か所) */
const isRead = (r: NonNullable<FormResponse['receipt']>) => r.read === 'read' && r.result !== null

/** 頭のマイナスの字(前の形の端末の入力の返金の印) */
const MINUS_HEAD = /^\s*[-−ー–]/

/** 読んだ・保存した商品の行の入力。マイナスの額は返金の行(表 RF の RF3)にし、額の字は符号を外す。負担は保存した値(AI の読みは持たないので家計費 = 表 BD) */
const itemDraftOf = (
  i: { name: string | null; itemCategoryId: number; taxRate: Rate; baseAmount: number; burden?: BurdenCode; burdenUserId?: number | null },
  itemCategoryId: number | null = i.itemCategoryId,
): ItemDraft => ({
  key: newKey(),
  name: i.name ?? '',
  itemCategoryId,
  burden: i.burden ?? DEFAULT_BURDEN,
  burdenUserId: i.burdenUserId ?? null,
  taxRate: i.taxRate,
  baseAmount: String(Math.abs(i.baseAmount)),
  minus: i.baseAmount < 0,
})

/**
 * 商品の行の符号つきの額(表 RF)。返金の行 = マイナスの支出(取り消し・返品・値引き。2026-12-03 利用者「マイナスの支出という感じの表現」→ 問いの答え「返金を追加」)。
 * 符号は行の印(minus)だけで決め、打った額の符号は見ない(iPhone の数字のキーボードに「-」が無いので、入り口を「− 返金」で分ける)。読めなければ null
 */
export function signedItem(i: Pick<ItemDraft, 'baseAmount' | 'minus'>): number | null {
  const n = parseYen(i.baseAmount)
  if (n === null) return null
  return i.minus ? -Math.abs(n) : Math.abs(n)
}

/** 読んだ・保存した値引き・外税の行の入力。額は符号を外して持ち(符号は表 AJ で決める)、税率は欄に出さずに持つ */
const adjustmentDraftOf = (a: { kind: 'discount' | 'tax'; taxRate: Rate; amount: number }): AdjustmentDraft => ({
  key: newKey(),
  kind: a.kind,
  taxRate: a.taxRate,
  amount: String(Math.abs(a.amount)),
})

/**
 * 値引き・外税の 1 行の符号つきの額(表 AJ の AJ1・AJ2)。買い物のレシート(商品の額の和が 0 以上)は外税がプラス・値引きがマイナス、
 * 返品のレシート(和が負)は逆(データと照合 §5)。打った・読んだ額の符号は見ない(AI の読み違いの符号も、端末に残した前の形の入力も、ここでそろう)。読めなければ null
 */
export function signedAdjustment(a: Pick<AdjustmentDraft, 'kind' | 'amount'>, itemsTotal: number): number | null {
  const n = parseYen(a.amount)
  if (n === null) return null
  const plus = (a.kind === 'tax') === itemsTotal >= 0
  return plus ? Math.abs(n) : -Math.abs(n)
}

const itemsTotalOf = (d: Pick<ExpenseDraft, 'items'>) => d.items.reduce((a, i) => a + (signedItem(i) ?? 0), 0)

/** 打った額を整数に。「1,280」「−20」「-20」を読む。読めなければ null */
export function parseYen(s: string): number | null {
  const t = s.replace(/[,\s]/g, '').replace(/^[−ー–]/, '-')
  return /^-?\d+$/.test(t) ? Number(t) : null
}

/** 合計 = 商品の値札の額の合計 + 値引き・外税の合計(§5 で配っても変わらない)。読めない額は 0 で数える */
export function totals(d: ExpenseDraft) {
  const itemsTotal = itemsTotalOf(d)
  const adjustmentsTotal = d.adjustments.reduce((a, x) => a + (signedAdjustment(x, itemsTotal) ?? 0), 0)
  return { itemsTotal, adjustmentsTotal, total: itemsTotal + adjustmentsTotal }
}

/** 表 T: 合計の行 */
export function totalLine(total: number, printedTotal: number | null): { row: 'T1' | 'T2' | 'T3'; text: string | null; ok: boolean } {
  if (printedTotal === null) return { row: 'T1', text: null, ok: true }
  if (total === printedTotal) return { row: 'T2', text: '✓ レシートの合計と一致', ok: true }
  return { row: 'T3', text: `レシートの合計 ${yen(printedTotal)} と ${yen(Math.abs(total - printedTotal))} 違う`, ok: false }
}

/** 値引き・外税の 1 行の説明: 「外税(¥33 · ¥157)· 値引き(−¥100)」(税率は出さない = 2026-12-03 利用者「税率とかいう項目いらない」) */
export function adjustmentSummary(adjs: AdjustmentDraft[], itemsTotal: number): string {
  const part = (kind: 'tax' | 'discount', label: string) => {
    const xs = adjs.filter((a) => a.kind === kind)
    if (xs.length === 0) return null
    return `${label}(${xs.map((a) => yen(signedAdjustment(a, itemsTotal) ?? 0)).join(' · ')})`
  }
  return [part('tax', '外税'), part('discount', '値引き')].filter((x) => x !== null).join(' · ')
}

/**
 * 値引き・外税の行の送る税率(表 AJ の AJ3・AJ4)。税率の欄は画面に出さない(2026-12-03 利用者「税率とかいう項目いらない」)。
 * 読んだ・保存した率は、その率の商品があるときだけ送る(8% の商品だけにかかる外税を全部の商品へ配り直さない)。
 * その率の商品が無ければ null(全部の商品に配る。率の見えない画面で「配る先が無い」にしない)
 */
function adjustmentRate(a: Pick<AdjustmentDraft, 'taxRate'>, items: { taxRate: Rate }[]): Rate {
  return a.taxRate !== null && items.some((i) => i.taxRate === a.taxRate) ? a.taxRate : null
}

export type Body = {
  occurredOn: string
  storeName: string
  paymentMethod: string
  fromAssetId: number | null
  items: { name: string | null; itemCategoryId: number; burden: BurdenCode; burdenUserId: number | null; taxRate: Rate; baseAmount: number }[]
  adjustments: { kind: 'discount' | 'tax'; amount: number; taxRate: Rate }[]
}

/** 保存の体を作る。入力の誤りがあれば、人に見せる文の並びを返す(口の検査 §2.2 と同じ条件を先に見る) */
export function toBody(d: ExpenseDraft, today = jstDate(new Date())): { ok: true; body: Body } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!isRealDate(d.occurredOn)) errors.push('日付を入れてください。')
  else if (d.occurredOn > today) errors.push('日付が今日より後です。買った日を入れてください。')
  if (d.paymentMethod === '') errors.push('支払元を選んでください。')
  if (d.items.length === 0) errors.push('商品を 1 つ以上入れてください。')
  const items = d.items.map((i, n) => {
    const no = `商品 ${n + 1}`
    const amount = signedItem(i)
    if (amount === null) errors.push(`${no}: 額を数字で入れてください。`)
    if (i.itemCategoryId === null) errors.push(`${no}: 商品カテゴリを選んでください。`)
    return {
      name: i.name.trim() === '' ? null : i.name.trim(),
      itemCategoryId: i.itemCategoryId ?? 0,
      burden: i.burden,
      burdenUserId: i.burdenUserId,
      taxRate: i.taxRate,
      baseAmount: amount ?? 0,
    }
  })
  const itemsTotal = itemsTotalOf(d)
  const adjustments = d.adjustments.map((a, n) => {
    const amount = signedAdjustment(a, itemsTotal)
    if (amount === null || amount === 0) errors.push(`値引き・外税 ${n + 1}: 0 でない額を数字で入れてください。`)
    return { kind: a.kind, amount: amount ?? 0, taxRate: adjustmentRate(a, items) }
  })
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, body: { occurredOn: d.occurredOn, storeName: d.storeName.trim(), paymentMethod: d.paymentMethod, fromAssetId: d.fromAssetId, items, adjustments } }
}
