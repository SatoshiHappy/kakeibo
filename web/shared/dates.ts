// 日付の基礎の計算(画面・Worker・API の入力の契約が使う。同じ規則を 1 か所に置く。2026-11-26 に worker/time.ts と src/lib/format.ts の写しを寄せた)
// 日時は UTC の ISO 8601(秒まで)。業務の日付は日本時間で決める(データと照合 §1.1)

/** 日本時間と UTC の差(夏時間は無い) */
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000

/** 今の時刻(UTC の ISO 8601。秒まで) */
export function nowIso(now = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** 日本時間の日付 YYYY-MM-DD */
export function jstDate(now = new Date()): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** YYYY-MM に n か月を足す(負なら引く。年をまたぐ) */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}

const DAY_MS = 86_400_000

/** YYYY-MM-DD に n 日を足す(負なら引く。月・年をまたぐ) */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10)
}

/** from から to までの日数(YYYY-MM-DD。to が前なら負) */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS)
}

/** 本当にある日か(YYYY-MM-DD の形で、2026-02-30 などを断る) */
export function isRealDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  // 月 13・日 32 などは Invalid Date(toISOString が投げる)なので先に見る
  const t = Date.parse(`${v}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
}

/** 日 date(YYYY-MM-DD)の曜日(0 = 日曜 … 6 = 土曜) */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}
