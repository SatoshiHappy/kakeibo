// 結合テストが表を直接触る文の置き場(基盤 §8.3 の段 1)。テストの準備と確かめは口(HTTP)で行い、
// 口で作れない状態(利用者の登録・テストの間の後始末・制約のテスト・古い形の行)だけをここの関数で作る・読む。
// 表を作り変える段(段 6)で変えてよいのはこのファイルだけ(テストの本体は変えない)
import { env } from 'cloudflare:workers'

/** テストの間に消す表(文に名前を埋めるので、ここに挙げた名前だけを受ける) */
type Table =
  | 'budgets'
  | 'card_charges'
  | 'expenses'
  | 'items'
  | 'match_rejections'
  | 'push_subscriptions'
  | 'receipt_images'
  | 'receipts'
  | 'recurring_expenses'
  | 'statement_imports'
  | 'stock_items'
  | 'stock_moves'

/** 表の行を全部消す(渡した順に 1 つの batch で。子の表を先に渡す) */
export async function clearTables(...tables: Table[]) {
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)))
}

/** 利用者を入れる(利用者は Access の許可と D1 の行で決まり、入れる口は無い) */
export async function addUser(email: string, displayName = email) {
  await env.DB.prepare(
    "INSERT INTO users (email, display_name, created_at) VALUES (?, ?, '2026-11-15T00:00:00Z') ON CONFLICT (email) DO NOTHING",
  )
    .bind(email, displayName)
    .run()
}

/** 支出の今の版(PUT の baseUpdatedAt に渡す) */
export async function versionOf(id: number) {
  return (await env.DB.prepare('SELECT updated_at FROM expenses WHERE id = ?').bind(id).first<{ updated_at: string }>())!.updated_at
}

/** 種類の参照の表(category_kinds)の code。並べて返す(表 M との一致を確かめる。読む口は無い) */
export async function kindCodes() {
  const { results } = await env.DB.prepare('SELECT code FROM category_kinds ORDER BY code').all<{ code: string }>()
  return results.map((r) => r.code)
}

/** 品物を通知済みにする(通知済みは cron の送信だけが書き、書く口は無い) */
export async function markAlerted(stockItemId: number, at: string) {
  await env.DB.prepare('UPDATE stock_items SET alerted_at = ? WHERE id = ?').bind(at, stockItemId).run()
}

/** 品物の通知済みの時刻(読む口は無い) */
export async function alertedAt(stockItemId: number) {
  return (await env.DB.prepare('SELECT alerted_at FROM stock_items WHERE id = ?').bind(stockItemId).first<{ alerted_at: string | null }>())!.alerted_at
}

/** 通知の購読(登録の順。読む口は無い) */
export async function pushSubscriptions() {
  const { results } = await env.DB.prepare('SELECT endpoint, p256dh FROM push_subscriptions ORDER BY id').all<{ endpoint: string; p256dh: string }>()
  return results
}
