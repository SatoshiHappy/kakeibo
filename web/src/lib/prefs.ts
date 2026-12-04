// 商品カテゴリと予算の画面の計算(データと照合 §4.11)
import type { Res } from '../../shared/contracts'
import { KIND_CODES, kindRule, kindsWith } from '../../shared/kinds'
import { parseYen } from './expenseForm'
import { yen } from './format'
import { budgetColors } from './itemCategories'

export type PrefsResponse = Res<'GET /api/prefs'>
export type PrefItemCategory = PrefsResponse['itemCategories'][number]

/** 予算の計: やめていない変動費の商品カテゴリの予算の合計(ホームの「予算」と同じ範囲。予算は表 M の monthly の種類だけが持つ = §4.11) */
export function budgetTotal(cats: PrefItemCategory[]) {
  return budgetRows(cats).reduce((a, c) => a + (c.budget ?? 0), 0)
}

/**
 * 予算の画面に並べる商品カテゴリ: やめていない、予算を持てるもの(表 M の monthly の種類で、未分類でない)。固定費・特別費・へそくりから・未分類は出さない
 * (2026-12-03 利用者「固定費は固定なので予算は不要」「特別費も臨時支出なので月々の予算は不要」。直すのは商品カテゴリの画面か、予算の画面のカテゴリ名から)
 */
export function budgetRows(cats: PrefItemCategory[]) {
  return cats.filter((c) => !c.retired && hasBudget(c))
}

/** 予算を持てる商品カテゴリか(表 M の monthly の種類で、未分類でない)。予算の画面の行と、商品カテゴリの画面の行の下の字が同じ判定を使う */
const hasBudget = (c: Pick<PrefItemCategory, 'kind' | 'systemRole'>) => kindRule(c.kind).monthly && c.systemRole !== 'uncategorized'

/** 商品カテゴリの点の色(ホーム・推移と同じ: 予算のある変動費に並び順で --c1〜)。予算の画面と商品カテゴリの画面が同じ色を出す */
export const categoryColors = (cats: PrefItemCategory[]) =>
  budgetColors(budgetRows(cats).map((c) => ({ itemCategoryId: c.id, kind: c.kind, budget: c.budget })))

/** 予算の入力欄の値: 空なら null(予算なし)、0 以上の整数ならその額、ほかは読めない(undefined) */
export function parseBudget(s: string): number | null | undefined {
  if (s.trim() === '') return null
  const n = parseYen(s)
  return n !== null && n >= 0 ? n : undefined
}

export type CategoryGroup = { kind: string; label: string; addable: boolean; rows: PrefItemCategory[] }

/**
 * 商品カテゴリの画面の箱: やめていない商品カテゴリを種類ごと(表 M の並び。表 M に無い種類 = M0 は最後に code の名前で)。やめた商品カテゴリは出さない
 * (2026-12-03 利用者「やめたカテゴリの表示も不要」)。箱の中は口の並び(sort_order)のまま。選べる種類(表 M の selectable)の箱は、空でも出して足せるようにする。
 * 選べない種類は商品カテゴリがあるときだけ出す
 */
export function categoryGroups(cats: readonly PrefItemCategory[]): CategoryGroup[] {
  const live = cats.filter((c) => !c.retired)
  const known: string[] = KIND_CODES
  const codes = [...known, ...new Set(live.map((c) => c.kind).filter((k) => !known.includes(k)))]
  return codes
    .map((kind) => ({ kind, label: kindRule(kind).label, addable: kindRule(kind).selectable, rows: live.filter((c) => c.kind === kind) }))
    .filter((g) => g.addable || g.rows.length > 0)
}

/** 商品カテゴリの画面の行の下の小さな字(表 CG の CG5〜CG7): 予算を持てるものは今月の予算か「予算なし」、繰り越すものは「繰り越す」 */
export function categoryMeta(c: PrefItemCategory): string {
  const budget = hasBudget(c) ? (c.budget === null ? '予算なし' : `予算 ${yen(c.budget)}`) : null
  // 繰り越すは予算を持つ種類だけで効く(種類を固定費などへ変えても carriesOver の値は残るので、種類で見る = 小窓の欄と同じ)
  return [budget, kindRule(c.kind).monthly && c.carriesOver ? '繰り越す' : null].filter((x) => x !== null).join(' · ')
}

/**
 * 商品カテゴリの小窓の種類の選択肢(表 M の並びの、選べる種類)。直す商品カテゴリの種類が選べない(表 M の selectable でない・表 M に無い M0)ときは、
 * その code も選択肢に残す(無いとブラウザが最初の種類を選び、名前だけ直しても種類を書き換えてしまう)
 */
export function kindOptions(current: string | null): { code: string; label: string }[] {
  const selectable: string[] = kindsWith('selectable')
  const codes = current === null || selectable.includes(current) ? selectable : [...selectable, current]
  return codes.map((code) => ({ code, label: kindRule(code).label }))
}
