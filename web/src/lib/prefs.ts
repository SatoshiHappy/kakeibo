// 商品カテゴリと予算の画面の計算(データと照合 §4.11)
import type { Res } from '../../shared/contracts'
import { kindRule, kindsWith } from '../../shared/kinds'
import { parseYen } from './expenseForm'

export type PrefsResponse = Res<'GET /api/prefs'>
export type PrefItemCategory = PrefsResponse['itemCategories'][number]

/** 予算の計: やめていない変動費の商品カテゴリの予算の合計(ホームの「予算」と同じ範囲。予算は表 M の monthly の種類だけが持つ = §4.11) */
export function budgetTotal(cats: PrefItemCategory[]) {
  return budgetRows(cats).reduce((a, c) => a + (c.budget ?? 0), 0)
}

/**
 * 予算の画面に並べる商品カテゴリ: やめていない、予算を持てるもの(表 M の monthly の種類で、未分類でない)。固定費・特別費・へそくりから・未分類は出さない
 * (2026-12-03 利用者「固定費は固定なので予算は不要」「特別費も臨時支出なので月々の予算は不要」。直すのは「商品カテゴリを直す」から)
 */
export function budgetRows(cats: PrefItemCategory[]) {
  return cats.filter((c) => !c.retired && kindRule(c.kind).monthly && c.systemRole !== 'uncategorized')
}

/** 予算の入力欄の値: 空なら null(予算なし)、0 以上の整数ならその額、ほかは読めない(undefined) */
export function parseBudget(s: string): number | null | undefined {
  if (s.trim() === '') return null
  const n = parseYen(s)
  return n !== null && n >= 0 ? n : undefined
}

/** 商品カテゴリ id を 1 つ前(-1)か後ろ(+1)へ動かした並び。端を越えるときは同じ並びを返す(§4.11) */
export function moveId(ids: number[], id: number, dir: -1 | 1): number[] {
  const i = ids.indexOf(id)
  const j = i + dir
  const other = ids[j]
  if (i < 0 || other === undefined) return ids
  const next = [...ids]
  next[i] = other
  next[j] = id
  return next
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
