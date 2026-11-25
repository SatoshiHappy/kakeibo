/** 誤りの名前(画面の誤りの表示に出す。利用者がスクリーンショットで知らせる手がかり。index.html の守り = 基盤 表 BF と同じ形: 名前 + 文の初めの 80 字) */
export function errorName(e: unknown): string {
  if (e instanceof Error) return `${e.name} ${e.message.slice(0, 80)}`
  return String(e).slice(0, 80)
}
