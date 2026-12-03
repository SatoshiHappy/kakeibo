// 明細の取り込み先の名前(statement_sources の code → 画面の名前)。取り込み先を足すときはここにも足す。知らない code はそのまま出す
const LABELS: Record<string, string> = { rakuten_card: '楽天カード' }

export const sourceLabel = (code: string) => LABELS[code] ?? code
