// 確かめて保存の画面の計算(DOM を使わない)。正本: データと照合 §4.7・表 V・表 T・§5
import { isRealDate, jstDate } from '../../shared/dates'
import type { AiErrorKind } from '../../shared/contracts/common'
import { ORIGIN_RULES, type OriginCode } from '../../shared/origins'
import { yen } from './format'
import { defaultPaidFrom, type PaidFromOption } from './paidFrom'
import { must } from '../../shared/must'

export type Rate = 0 | 8 | 10 | null
export type ItemCategory = { id: number; name: string; kind: string; retired: boolean; systemRole: string | null }
export type PaymentMethod = { code: string; label: string; cardCompatible: boolean }
export type StockChoice = { id: number; name: string; retired: boolean }

export type AiRead = {
  storeName: string
  purchasedOn: string | null
  paymentMethod: string
  /** stockItemId・stockQuantity は在庫の当て方を足す前に読んだ下書きには無い */
  items: { name: string; baseAmount: number; taxRate: Rate; itemCategoryId: number; stockItemId?: number | null; stockQuantity?: number | null }[]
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
  /** 何回目の読みか(表 RV) */
  attempt: number
  errorKind: AiErrorKind | null
  result: AiRead | null
  expenseId: number | null
  images: { position: number; stored: boolean }[]
}

/** 読み直しの間の口の応答(表 RV) */
export type RereadPost = 'pending' | 'done' | 'refused' | 'offline'
/**
 * 確かめて保存の画面の読み直しの間に、押した後に取れた最新の応答で次を決める(データと照合の表 RV)。
 * round = 押した時の回。latest = 取れた最新の応答のレシート(押した時は押す前の応答も渡してよい = 回 n・読み取り中でない・保存していないので待ちにしかならない。
 * 断られた・届かなかった後は、その後に取れたものだけ。まだ取れていなければ null、無い = 404 は 'not_found')。
 * wait = 読み直しの間のまま / rebuild = 応答で入力を作り直す / keep = 終えて入力はそのまま / leave = 終えて行の画面へ(V4・V8)。
 * 口の応答が通ったら(done)、呼び手が応答を cache に入れてから呼ぶ
 */
export function rereadStep(round: number, post: RereadPost, latest: Pick<ReceiptDetail, 'read' | 'attempt' | 'expenseId'> | 'not_found' | null): 'wait' | 'rebuild' | 'keep' | 'leave' {
  if (latest !== null && latest !== 'not_found' && latest.expenseId !== null) return 'leave' // RV1
  if (latest === 'not_found') return 'leave' // RV2
  if (post === 'done') return 'rebuild' // RV3
  if (latest === null) return 'wait' // RV6・RV9
  if (latest.read === 'reading') return 'wait' // RV4
  if (latest.attempt > round) return 'rebuild' // RV5
  return post === 'pending' ? 'wait' : 'keep' // RV6・RV7・RV8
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
    taxRate: Rate
    baseAmount: number
    amount: number
    stockItemId: number | null
    stockQuantity: number | null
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
  stockItems: StockChoice[]
  receipt: ReceiptDetail | null
  expense: ExpenseDetail | null
}

/** 入力中の値。額は打ちかけ(「-」だけ等)を持てるよう文字で持つ */
export type ItemDraft = { key: string; name: string; itemCategoryId: number | null; taxRate: Rate; baseAmount: string; stockItemId: number | null; stockQuantity: string }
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
      const { categoryId, ...it } = item as ItemDraft & { categoryId?: number | null }
      return { ...it, itemCategoryId: it.itemCategoryId !== undefined ? it.itemCategoryId : (categoryId ?? null) }
    }),
  }
}

/** 端末に残した入力を読み、今の形にする(残っていなければ null)。形が崩れていれば拒否の Promise にする(呼ぶ側の誤りの道で受けて、読み込み中のまま止めない) */
export function loadStoredDraft(read: () => Promise<unknown>): Promise<ExpenseDraft | null> {
  return read().then((d) => (d === undefined || d === null ? null : fromStoredDraft(d)))
}

export type Mode = { kind: 'receipt'; receiptId: number } | { kind: 'new' } | { kind: 'expense'; expenseId: number }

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
  taxRate: null,
  baseAmount: '',
  stockItemId: null,
  stockQuantity: '',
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

/** AI が当てた在庫の品物。今も使える品物(やめていない)だけ入れる */
function aiStock(i: AiRead['items'][number], stock: StockChoice[]): Pick<ItemDraft, 'stockItemId' | 'stockQuantity'> {
  const id = i.stockItemId ?? null
  if (id === null || !stock.some((s) => s.id === id && !s.retired)) return { stockItemId: null, stockQuantity: '' }
  return { stockItemId: id, stockQuantity: String(i.stockQuantity ?? 1) }
}

/** 表 V(V8 を除く)。manual = 読み取り中に「待たずに手で入力する」を押した */
export function startOf(mode: Mode, data: FormResponse, now = new Date(), manual = false): Start {
  const cats = data.itemCategories
  if (mode.kind === 'new') return { row: 'V5', draft: blank(jstDate(now), data) }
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
        items: e.items.map((i) => ({
          key: newKey(),
          name: i.name ?? '',
          itemCategoryId: i.itemCategoryId,
          taxRate: i.taxRate,
          baseAmount: String(i.baseAmount),
          stockItemId: i.stockItemId,
          stockQuantity: i.stockQuantity === null ? '' : String(i.stockQuantity),
        })),
        adjustments: e.adjustments.map((a) => ({ key: newKey(), kind: a.kind, taxRate: a.taxRate, amount: String(a.amount) })),
      },
    }
  }
  const r = must(data.receipt, 'レシートの画面の応答はレシートを持つ')
  if (r.expenseId !== null) return { row: 'V4', to: `/expenses/${r.expenseId}` }
  const uploadedOn = jstDate(new Date(r.uploadedAt))
  if (r.read === 'reading' && !manual) return { row: 'V2' }
  if (r.read !== 'read' || r.result === null) return { row: 'V3', draft: blank(uploadedOn, data) }
  const ai = r.result
  const usable = new Set(cats.filter((c) => !c.retired).map((c) => c.id))
  const fallback = uncategorizedId(cats)
  return {
    row: 'V1',
    draft: {
      clientRequestId: newKey(),
      storeName: ai.storeName,
      occurredOn: ai.purchasedOn !== null && isRealDate(ai.purchasedOn) ? ai.purchasedOn : uploadedOn,
      // AI が読んだ決済方法は使わない(表 PF の脚注: 新しい支出はいつも楽天カード)
      ...defaultPaidFrom(data.paidFrom),
      items:
        ai.items.length === 0
          ? [blankItem(fallback)]
          : ai.items.map((i) => ({
              key: newKey(),
              name: i.name,
              itemCategoryId: usable.has(i.itemCategoryId) ? i.itemCategoryId : fallback,
              taxRate: i.taxRate,
              baseAmount: String(i.baseAmount),
              ...aiStock(i, data.stockItems),
            })),
      adjustments: ai.adjustments.map((a) => ({ key: newKey(), kind: a.kind, taxRate: a.taxRate, amount: String(a.amount) })),
    },
  }
}

const MINUS = /^\s*[-−ー–]/

/** 額の欄の字がマイナスか(「−」のボタンの押された印) */
export const isNegativeYen = (s: string) => MINUS.test(s)

/** 額の欄の符号を変える(空なら「-」だけを置き、続けて数字を打てるようにする) */
export const flipSign = (s: string) => (MINUS.test(s) ? s.replace(MINUS, '') : `-${s.trim()}`)

/** 打った額を整数に。「1,280」「−20」「-20」を読む。読めなければ null */
export function parseYen(s: string): number | null {
  const t = s.replace(/[,\s]/g, '').replace(/^[−ー–]/, '-')
  return /^-?\d+$/.test(t) ? Number(t) : null
}

/** 合計 = 商品の値札の額の合計 + 値引き・外税の合計(§5 で配っても変わらない)。読めない額は 0 で数える */
export function totals(d: ExpenseDraft) {
  const itemsTotal = d.items.reduce((a, i) => a + (parseYen(i.baseAmount) ?? 0), 0)
  const adjustmentsTotal = d.adjustments.reduce((a, x) => a + (parseYen(x.amount) ?? 0), 0)
  return { itemsTotal, adjustmentsTotal, total: itemsTotal + adjustmentsTotal }
}

/** 表 T: 合計の行 */
export function totalLine(total: number, printedTotal: number | null): { row: 'T1' | 'T2' | 'T3'; text: string | null; ok: boolean } {
  if (printedTotal === null) return { row: 'T1', text: null, ok: true }
  if (total === printedTotal) return { row: 'T2', text: '✓ レシートの合計と一致', ok: true }
  return { row: 'T3', text: `レシートの合計 ${yen(printedTotal)} と ${yen(Math.abs(total - printedTotal))} 違う`, ok: false }
}

const rateLabel = (r: Rate) => (r === null ? '' : `${r}% `)

/** 値引き・外税の 1 行の説明: 「外税(8% ¥33 · 10% ¥157)· 値引き −¥100」 */
export function adjustmentSummary(adjs: AdjustmentDraft[]): string {
  const part = (kind: 'tax' | 'discount', label: string) => {
    const xs = adjs.filter((a) => a.kind === kind)
    if (xs.length === 0) return null
    return `${label}(${xs.map((a) => `${rateLabel(a.taxRate)}${yen(parseYen(a.amount) ?? 0)}`).join(' · ')})`
  }
  return [part('tax', '外税'), part('discount', '値引き')].filter((x) => x !== null).join(' · ')
}

export type Body = {
  occurredOn: string
  storeName: string
  paymentMethod: string
  fromAssetId: number | null
  items: { name: string | null; itemCategoryId: number; taxRate: Rate; baseAmount: number; stockItemId: number | null; stockQuantity: number | null }[]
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
    const amount = parseYen(i.baseAmount)
    if (amount === null) errors.push(`${no}: 額を数字で入れてください。`)
    if (i.itemCategoryId === null) errors.push(`${no}: 商品カテゴリを選んでください。`)
    const qty = i.stockItemId === null ? null : parseYen(i.stockQuantity)
    if (i.stockItemId !== null && (qty === null || qty < 1)) errors.push(`${no}: 在庫に足す個数を 1 以上で入れてください。`)
    if (i.stockItemId !== null && amount !== null && amount <= 0) errors.push(`${no}: 返品・0 円の商品は在庫に足せません。品物を「なし」にしてください。`)
    return {
      name: i.name.trim() === '' ? null : i.name.trim(),
      itemCategoryId: i.itemCategoryId ?? 0,
      taxRate: i.taxRate,
      baseAmount: amount ?? 0,
      stockItemId: i.stockItemId,
      stockQuantity: i.stockItemId === null ? null : (qty ?? 0),
    }
  })
  const adjustments = d.adjustments.map((a, n) => {
    const amount = parseYen(a.amount)
    if (amount === null || amount === 0) errors.push(`値引き・外税 ${n + 1}: 0 でない額を数字で入れてください。`)
    return { kind: a.kind, amount: amount ?? 0, taxRate: a.taxRate }
  })
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, body: { occurredOn: d.occurredOn, storeName: d.storeName.trim(), paymentMethod: d.paymentMethod, fromAssetId: d.fromAssetId, items, adjustments } }
}
