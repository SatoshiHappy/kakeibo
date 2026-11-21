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

/** レシートの読み取りの回・状態・結果(回と状態の値は読む口に出ない) */
export async function receiptAi(receiptId: number) {
  const r = (await env.DB.prepare('SELECT ai_attempt, ai_status, ai_result FROM receipts WHERE id = ?').bind(receiptId).first<{ ai_attempt: number; ai_status: string; ai_result: string | null }>())!
  return { attempt: r.ai_attempt, status: r.ai_status, result: r.ai_result }
}

/** レシートの読み取りの回を進める(読み取りの途中にほかの人が読み直した状態。口では同時に起こせない) */
export async function setReceiptAttempt(receiptId: number, attempt: number) {
  await env.DB.prepare('UPDATE receipts SET ai_attempt = ? WHERE id = ?').bind(attempt, receiptId).run()
}

/** レシートの写真の置き場(R2)の鍵(写真の位置の順。読む口に出ない) */
export async function receiptImageKeys(receiptId: number) {
  const { results } = await env.DB.prepare('SELECT r2_key FROM receipt_images WHERE receipt_id = ? ORDER BY position').bind(receiptId).all<{ r2_key: string }>()
  return results.map((r) => r.r2_key)
}

/** 表の行の数(「何も書かない」を表の全体で確かめる。月をまたいで数える口は無い) */
export async function countRows(table: Table) {
  return (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n
}

/**
 * 明細データの行(id の順)と、行が指す支出・指し方。読む口は無い。
 * 形は今の列の名前のまま返す(段 6 で表が変わっても、ここで同じ形に直してテストの本体を変えない)
 */
export async function statementRows() {
  const { results } = await env.DB.prepare('SELECT id, used_on, amount, fee, expense_id, expense_origin FROM card_charges ORDER BY id').all<{
    id: number
    used_on: string
    amount: number | null
    fee: number
    expense_id: number | null
    expense_origin: string | null
  }>()
  return results
}

/** 支出の全部(id の順。月をまたいで読む口は無い)。amount = 支出の額(商品の額の和)。形は statementRows と同じく今の列の名前 */
export async function expenseRows() {
  const { results } = await env.DB.prepare(
    'SELECT id, origin, spent_on, (SELECT SUM(amount) FROM items WHERE expense_id = e.id) AS amount FROM expenses e ORDER BY id',
  ).all<{ id: number; origin: string; spent_on: string; amount: number }>()
  return results
}

/** やめた商品カテゴリを全部戻す(テストの間の後始末。全部を戻す口は無い) */
export async function unretireCategories() {
  await env.DB.prepare('UPDATE categories SET retired_at = NULL').run()
}

/** 支出の版を書き換える(口の確かめの後・書く前に、ほかの人の直しが入った状態。口では同時に起こせない) */
export async function setExpenseVersion(expenseId: number, updatedAt: string) {
  await env.DB.prepare('UPDATE expenses SET updated_at = ? WHERE id = ?').bind(updatedAt, expenseId).run()
}

/** 支出を作った時刻(読む口に出ない) */
export async function createdAtOf(expenseId: number) {
  return (await env.DB.prepare('SELECT created_at FROM expenses WHERE id = ?').bind(expenseId).first<{ created_at: string }>())!.created_at
}
