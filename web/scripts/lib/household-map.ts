// 世帯の対応(Worker の秘密の値 HOUSEHOLD_MAP = メール → 世帯のキー。基盤 §9.3)を、世帯ごとの書き出しの users から作る計算
import type { Snapshot } from '../../worker/db/store'
import type { HouseholdKey } from '../../worker/domain/store'

/** 書き出しの users のメール(小文字) */
export function emailsOf(snap: Snapshot): string[] {
  const users = snap.tables.find((t) => t.name === 'users')
  if (!users) throw new Error('users_missing: 書き出しに users の表が無い')
  const col = users.columns.indexOf('email')
  if (col < 0) throw new Error('users_email_missing: users に email の列が無い')
  return users.rows.map((r) => String(r[col]).toLowerCase())
}

/** 世帯ごとのメールから対応を作る。2 つの世帯に同じメールがあれば作らずに投げる(1 つのメールに 1 つの世帯 = 表 HD の「起きない」行) */
export function householdMap(byHousehold: ReadonlyArray<readonly [HouseholdKey, readonly string[]]>): Record<string, HouseholdKey> {
  const map: Record<string, HouseholdKey> = {}
  const duplicated = new Set<HouseholdKey>()
  for (const [key, emails] of byHousehold) {
    for (const email of emails) {
      const other = map[email]
      if (other !== undefined && other !== key) {
        duplicated.add(other)
        duplicated.add(key)
      }
      map[email] = key
    }
  }
  // メールは出さない(家族の個人情報)。どの世帯どうしが重なったかだけ
  if (duplicated.size > 0) throw new Error(`household_map_conflict: 同じメールが 2 つの世帯にある(${[...duplicated].sort().join('・')})`)
  return map
}
