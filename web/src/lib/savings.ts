// ホームの浮いた額の出し方。正本: docs/設計/データと照合.md §4.13・表 X

export type Savings = { total: number; months: number; current: number | null }

/** 表 X。出さないなら null。withCurrent = 累計 + 今月の見込み(見込みが無ければ null) */
export function savingsLine(s: Savings | null): { total: number; withCurrent: number | null } | null {
  if (s === null) return null // X5: 今月でない月を見ている(口が読まない)
  if (s.months === 0 && s.current === null && s.total === 0) return null // X4
  return { total: s.total, withCurrent: s.current === null ? null : s.total + s.current } // X1・X2・X3・X6
}
