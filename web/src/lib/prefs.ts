// 商品カテゴリと予算の画面の計算(データと照合 §4.11)
import type { Res } from '../../shared/contracts'
import { KIND_CODES, kindRule } from '../../shared/kinds'
import { parseYen } from './expenseForm'

export type PrefsResponse = Res<'GET /api/prefs'>
export type PrefItemCategory = PrefsResponse['itemCategories'][number]

/** 予算の計: やめていない毎月変わる商品カテゴリの予算の合計(ホームの「予算」と同じ範囲。予算は表 M の monthly の種類だけが持つ = §4.11) */
export function budgetTotal(cats: PrefItemCategory[]) {
  return cats.filter((c) => !c.retired && kindRule(c.kind).monthly).reduce((a, c) => a + (c.budget ?? 0), 0)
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
  if (i < 0 || j < 0 || j >= ids.length) return ids
  const next = [...ids]
  next[i] = ids[j]!
  next[j] = id
  return next
}

/**
 * 商品カテゴリの小窓の種類の選択肢(表 M の並び)。直す商品カテゴリの種類が表 M に無い(M0)ときは、その code も選択肢に残す
 * (無いとブラウザが最初の種類を選び、名前だけ直しても種類を書き換えてしまう)
 */
export function kindOptions(current: string | null): { code: string; label: string }[] {
  const codes: string[] = current === null || (KIND_CODES as string[]).includes(current) ? KIND_CODES : [...KIND_CODES, current]
  return codes.map((code) => ({ code, label: kindRule(code).label }))
}
