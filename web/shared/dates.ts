// 日付の計算(画面の入力の確かめと、口の入力の契約 shared/contracts/inputs.ts の両方が使う。同じ規則を 1 か所に置く)

/** 本当にある日か(YYYY-MM-DD の形で、2026-02-30 などを断る) */
export function isRealDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  // 月 13・日 32 などは Invalid Date(toISOString が投げる)なので先に見る
  const t = Date.parse(`${v}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
}
