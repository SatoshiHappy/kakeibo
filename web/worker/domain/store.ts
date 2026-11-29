// 世帯の DO の名前と移行の段取りの計算(基盤 §9.3・§9.4・表 IM)。D1・DO に触れない

/** 世帯のキー(worker/households.ts の HOUSEHOLDS のキーと同じ。test/households.test.ts が比べる) */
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

/**
 * 世帯のキー → 今の DO の名前(基盤 §9.3)。本番の要求はみなこの名前の DO に届く(worker/front.ts = 表 HD)。名前を替えると、取り込みファイルの無い名前は起きない(HD6 の 500)。
 * 戻しは、この 1 行を次の名前に替えて出す(§8.3)
 */
export const CURRENT_STORES: Readonly<Record<HouseholdKey, string>> = { family: 'family-1', mother: 'mother-1' }

/**
 * 世帯の対応(Worker の秘密の値 HOUSEHOLD_MAP。基盤 §9.3・表 HD の HD3)を読む: JSON の object で、キーは小文字のメール、値は世帯のキー。
 * 無い・JSON でない・形が違う・値が世帯のキーでない・キーが小文字でない、のどれかなら null(HD3 = 500)
 */
export function parseHouseholdMap(raw: string | undefined): ReadonlyMap<string, HouseholdKey> | null {
  if (raw === undefined) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null
  const map = new Map<string, HouseholdKey>()
  for (const [email, value] of Object.entries(json)) {
    const key = HOUSEHOLD_KEYS.find((k) => k === value)
    if (!key || email !== email.toLowerCase()) return null
    map.set(email, key)
  }
  return map
}

/** 運用が呼べる DO の名前(§9.3): 世帯の一覧の名前と、同じ世帯のキーで一覧の番号より大きい番号の名前 */
export function isCallableStore(name: string, current: Readonly<Record<HouseholdKey, string>> = CURRENT_STORES): boolean {
  const n = parseStoreName(name)
  if (!n) return false
  const now = parseStoreName(current[n.key])
  return now !== null && n.no >= now.no
}

/** 世帯の一覧の名前か(凍結が止める DO = 規則 F) */
export const isListedStore = (name: string, current: Readonly<Record<HouseholdKey, string>> = CURRENT_STORES) => Object.values(current).includes(name)

/** 運用の操作の種類(基盤 §9.5 の規則 W。生の SQL を流す種類は持たない) */
export const OP_KINDS = ['export', 'api'] as const
export type OpKind = (typeof OP_KINDS)[number]

/**
 * 操作のファイルの名前 `<id>.<種類>`(表 OW の OW3。id = 英数字・`_`・`-`、種類を知っている)なら種類を返し、ほかは null。
 * suffix = 最初の `.` の後(凍結が止める種類か = 規則 F の判定に使う)。結果のキーはファイルの名前そのもの(id では分けない)
 */
export function parseOpFile(file: string): { kind: OpKind | null; suffix: string } {
  const dot = file.indexOf('.')
  const suffix = dot < 0 ? '' : file.slice(dot + 1)
  const m = file.match(/^[A-Za-z0-9_-]+\.([a-z]+)$/)
  const kind = m ? (OP_KINDS.find((k) => k === m[1]) ?? null) : null
  return { kind, suffix }
}

/** 凍結が止める種類(規則 F。家族の記録を書きうる操作) */
export const writesRecords = (suffix: string) => suffix === 'api'
