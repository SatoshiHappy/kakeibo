// 世帯の DO の名前と移行の段取りの計算(基盤 §9.3・§9.4・表 IM)。D1・DO に触れない

/** 世帯のキー(worker/households.ts の HOUSEHOLDS の名前と同じ。test/households.test.ts が比べる) */
export const HOUSEHOLD_KEYS = ['family', 'mother'] as const
export type HouseholdKey = (typeof HOUSEHOLD_KEYS)[number]

/** DO の名前 = `<世帯のキー>-<通し番号>`(例 `family-1`)。形が違えば null */
export function parseStoreName(name: string): { key: HouseholdKey; no: number } | null {
  const m = name.match(/^([a-z]+)-([1-9]\d*)$/)
  if (!m) return null
  const key = HOUSEHOLD_KEYS.find((k) => k === m[1])
  return key ? { key, no: Number(m[2]) } : null
}

/** a が b の頭からの並び(a = b の先頭の a.length 個)か */
const isPrefix = (a: readonly string[], b: readonly string[]) => a.length <= b.length && a.every((x, i) => x === b[i])

/**
 * 表がある DO の移行の段取り(表 IM の IM1)。当てた移行がコードの移行の頭からの並びでなければ unknown(コードの知らない移行の行がある
 * = 新しい版の後に前の版を出した。投げる)。そうでなければ、まだ当てていない移行を返す
 */
export function migrationPlan(applied: readonly string[], code: readonly string[]): { kind: 'unknown' } | { kind: 'ok'; pending: string[] } {
  if (!isPrefix(applied, code)) return { kind: 'unknown' }
  return { kind: 'ok', pending: code.slice(applied.length) }
}

/** 表 IM の IM3: 取り込みファイルの頭が、この DO に入れてよいものか(合わなければ理由) */
export function importRefusal(head: { householdKey: string; migrations: readonly string[] }, own: HouseholdKey, code: readonly string[]): string | null {
  if (head.householdKey !== own) return 'household_key_mismatch'
  if (!isPrefix(head.migrations, code)) return 'migrations_not_prefix'
  return null
}
