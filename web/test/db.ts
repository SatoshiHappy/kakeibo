// 結合テストが表を直接触る文の置き場(基盤 §8.3 の段 1)。テストの準備と確かめは口(HTTP)で行い、
// 口で作れない状態と読めない値だけをここの関数で作る・読む: 利用者の登録・テストの間の後始末・口では同時に起こせない割り込み・
// 口が今日より前を断る過去の状態・読む口の無い値(通知済み・購読・読み取りの回など)・表のトリガーと制約の確かめ。
// 表を作り変える段(段 6)では、ここの関数の中身を新しい表に合わせ、返す形は保つ(テストの本体を変えない)。
// ほかに表を直接触るのは、移行を当てる準備(apply-migrations.ts)・制約のテスト(schema.test.ts)だけ。口では起こせない書く前の割り込みは、層の文をここの runWrites で流す
import { transactOk, type Write } from '../worker/db/run'
import { CURRENT_STORES, type HouseholdKey } from '../worker/domain/store'
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { storeStub } from '../worker/household-store'
import type { Bindings } from '../worker/types'
import { storeD1, withHouseholdDb } from './store-db'

export { withHouseholdDb }

/** 世帯の今の DO(テストは家族の世帯で走らせる。母は世帯をまたぐ振り分けのテストだけ) */
const DB = storeD1('family')
const DB_MOTHER = storeD1('mother')

/** テストで足した利用者の世帯(Worker の世帯の対応 = 秘密の値 HOUSEHOLD_MAP を、ここから作って渡す。test/helpers.ts の request) */
export const registeredHouseholds = new Map<string, HouseholdKey>()

/** テストの間に消す表。消す順(外部キーで指す側 = 子が先)。clearTables はこの順に並べ直して消す */
const CLEAR_ORDER = [
  'todo_recipients',
  'todos',
  'entry_history',
  'match_rejections',
  'push_subscriptions',
  'items',
  'entries',
  'statement_rows',
  'statement_imports',
  'receipt_images',
  'receipts',
  'recurring_entries',
  'budgets',
  'contribution_celebrations',
  'contribution_payments',
  'contribution_amounts',
  'wedding_fund_amounts',
  'account_snapshots',
  'emergency_fund',
  'extra_settlements',
  'asset_balances',
] as const
type Table = (typeof CLEAR_ORDER)[number]

/** 表の行を全部消す(1 つの batch で。順は渡した順でなく CLEAR_ORDER) */
export async function clearTables(...tables: Table[]) {
  const set = new Set(tables)
  await DB.batch(CLEAR_ORDER.filter((t) => set.has(t)).map((t) => DB.prepare(`DELETE FROM ${t}`)))
}

/** 利用者を入れる(利用者は Access の許可と D1 の行で決まり、入れる口は無い) */
/** 世帯の対応に足す(1 つのメールは 1 つの世帯 = 表 HD の「起きない」行。ほかの世帯に居れば投げる) */
function register(email: string, household: HouseholdKey) {
  const key = email.toLowerCase()
  const other = registeredHouseholds.get(key)
  if (other !== undefined && other !== household) throw new Error(`test_household_conflict: ${key} は ${other} の世帯に居る`)
  registeredHouseholds.set(key, household)
}

export async function addUser(email: string, displayName = email) {
  register(email, 'family')
  await DB.prepare(
    "INSERT INTO users (email, display_name, created_at) VALUES (?, ?, '2026-11-15T00:00:00Z') ON CONFLICT (email) DO NOTHING",
  )
    .bind(email, displayName)
    .run()
}

/** 種類の参照の表(item_category_kinds)の code。並べて返す(表 M との一致を確かめる。読む口は無い) */
export async function kindCodes() {
  const { results } = await DB.prepare('SELECT code FROM item_category_kinds ORDER BY code').all<{ code: string }>()
  return results.map((r) => r.code)
}

/** 読み取りの状態・失敗の種類の参照テーブルの code(読む API が無い値。test/reference-codes.test.ts) */
export async function referenceCodes(table: 'ai_read_states' | 'ai_error_kinds' | 'entry_history_actions' | 'entry_history_vias') {
  const { results } = await DB.prepare(`SELECT code FROM ${table} ORDER BY code`).all<{ code: string }>()
  return results.map((r) => r.code)
}

/** 決済方法の参照テーブル(読む API は選べるものと名前だけを返す) */
export async function paymentMethodRows() {
  const { results } = await DB.prepare('SELECT code, card_compatible, statement_expected, selectable FROM payment_methods ORDER BY code').all<{
    code: string
    card_compatible: number
    statement_expected: number
    selectable: number
  }>()
  return results
}

/** 出所の参照の表(entry_origins)の code。並べて返す(shared/origins.ts との一致を確かめる。読む口は無い) */
export async function originCodes() {
  const { results } = await DB.prepare('SELECT code FROM entry_origins ORDER BY code').all<{ code: string }>()
  return results.map((r) => r.code)
}

/** ToDo の通知の宛先の行の数(消した ToDo の宛先が残らないことを確かめる。読む口は無い) */
export async function todoRecipientCount() {
  return (await DB.prepare('SELECT count(*) AS n FROM todo_recipients').first<{ n: number }>())!.n
}

/** 家族の世帯の DO の Alarm を今すぐ走らせる(掛かっていなければ false) */
export async function runHouseholdAlarm() {
  return runDurableObjectAlarm(storeStub(env as unknown as Bindings, CURRENT_STORES.family))
}

/** 家族の世帯の DO に Alarm を掛ける(前の版が掛けた Alarm の代わり。掛ける口は無い) */
export async function setHouseholdAlarm(at: number) {
  await runInDurableObject(storeStub(env as unknown as Bindings, CURRENT_STORES.family), (_i, state) => state.storage.setAlarm(at))
}

/** 家族の世帯の DO の Alarm の時刻(無ければ null。読む口は無い) */
export async function householdAlarm() {
  return runInDurableObject(storeStub(env as unknown as Bindings, CURRENT_STORES.family), (_i, state) => state.storage.getAlarm())
}

/** 通知の購読(登録の順。読む口は無い) */
export async function pushSubscriptions() {
  const { results } = await DB.prepare('SELECT endpoint, p256dh FROM push_subscriptions ORDER BY id').all<{ endpoint: string; p256dh: string }>()
  return results
}

/** レシートの読み取りの回・状態・結果(回と状態の値は読む口に出ない) */
export async function receiptAi(receiptId: number) {
  const r = (await DB.prepare('SELECT ai_attempt, ai_status, ai_result FROM receipts WHERE id = ?').bind(receiptId).first<{ ai_attempt: number; ai_status: string; ai_result: string | null }>())!
  return { attempt: r.ai_attempt, status: r.ai_status, result: r.ai_result }
}

/** レシートの読み取りの回を進める(読み取りの途中にほかの人が読み直した状態。口では同時に起こせない) */
export async function setReceiptAttempt(receiptId: number, attempt: number) {
  await DB.prepare('UPDATE receipts SET ai_attempt = ? WHERE id = ?').bind(attempt, receiptId).run()
}

/** レシートの写真の置き場(R2)の鍵(写真の位置の順。読む口に出ない) */
export async function receiptImageKeys(receiptId: number) {
  const { results } = await DB.prepare('SELECT r2_key FROM receipt_images WHERE receipt_id = ? ORDER BY position').bind(receiptId).all<{ r2_key: string }>()
  return results.map((r) => r.r2_key)
}

/** 表の行の数(「何も書かない」を表の全体で確かめる。月をまたいで数える口は無い) */
export async function countRows(table: Table) {
  return (await DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n
}

/**
 * 明細データの行(id の順)と、行が指す支出・指し方。読む口は無い。
 * 形は今の列の名前のまま返す(段 6 で表が変わっても、ここで同じ形に直してテストの本体を変えない)
 */
export async function statementRowsInDb() {
  const { results } = await DB.prepare('SELECT id, occurred_on AS used_on, amount, fee, entry_id AS expense_id, entry_origin AS expense_origin FROM statement_rows ORDER BY id').all<{
    id: number
    used_on: string
    amount: number | null
    fee: number
    expense_id: number | null
    expense_origin: string | null
  }>()
  return results
}

/** 明細データの楽天カードだけの列のうち、今は読む口の無いもの(id の順) */
export async function statementRawCells() {
  const { results } = await DB.prepare('SELECT month_payment_cell, billed_cell FROM statement_rows ORDER BY id').all<{ month_payment_cell: string | null; billed_cell: string | null }>()
  return results
}

/** 支出の全部(id の順。月をまたいで読む口は無い)。amount = 支出の額(商品の額の和)。形は statementRowsInDb と同じく今の列の名前 */
export async function expenseRows() {
  const { results } = await DB.prepare(
    'SELECT id, origin, occurred_on AS spent_on, (SELECT SUM(amount) FROM items WHERE entry_id = e.id) AS amount FROM entries e ORDER BY id',
  ).all<{ id: number; origin: string; spent_on: string; amount: number }>()
  return results
}

/**
 * 収入・資金移動の入出金を 1 件入れる(収入・資金移動を作る口はまだ無い。基盤 §8.4 の E7 を確かめるため)。
 * 資金移動は出る資産・入る資産の片方が要る(表 AS)ので、資産を 1 つ作って出る資産にする。入れた入出金の id を返す
 */
export async function seedNonExpense(kind: 'income' | 'transfer', occurredOn: string, amount: number, key: string) {
  let from: number | null = null
  if (kind === 'transfer') {
    // 名義が世帯の財布は家計の口座 1 つだけ(索引 assets_household_account)なので、貯蓄の資産にする
    await DB.prepare("INSERT INTO assets (name, kind, sort_order, created_at) VALUES (?, 'savings', 1, '2026-01-01T00:00:00Z') ON CONFLICT DO NOTHING").bind('E7 の貯蓄').run()
    from = (await DB.prepare('SELECT id FROM assets WHERE name = ?').bind('E7 の貯蓄').first<{ id: number }>())!.id
  }
  const inserted = await DB.prepare(
    `INSERT INTO entries (kind, origin, client_request_id, occurred_on, from_asset_id, amount, registered_by, created_at, updated_at)
     VALUES (?, 'person', ?, ?, ?, ?, (SELECT MIN(id) FROM users), '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  )
    .bind(kind, key, occurredOn, from, amount)
    .run()
  return inserted.meta.last_row_id
}

/** やめた商品カテゴリを全部戻す(テストの間の後始末。全部を戻す口は無い) */
export async function unretireItemCategories() {
  await DB.prepare('UPDATE item_categories SET retired_at = NULL').run()
}

/** 支出を作った時刻(読む口に出ない) */
export async function createdAtOf(expenseId: number) {
  return (await DB.prepare('SELECT created_at FROM entries WHERE id = ?').bind(expenseId).first<{ created_at: string }>())!.created_at
}

/** 毎月決まった支出の登録を直接入れる(次に作る日を過去にするため。口は今日より前を断る)。登録者は email の利用者(先に addUser する)。id を返す */
export async function seedRecurring(o: { day: number; nextOn: string; ended?: boolean; amount?: number; payment?: string; fromAssetId?: number; itemCategory?: number; burden?: string; key: string; email?: string }) {
  const email = o.email ?? 'alice@example.com'
  const user = await DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: number }>()
  if (!user) throw new Error(`seedRecurring: 利用者 ${email} がいない(先に addUser する)`)
  await DB.prepare(
    `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, burden, amount, payment_method, from_asset_id, day_of_month, next_on, ended_at, created_by, created_at, updated_at)
     VALUES (?, 'expense', '家賃', ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  )
    .bind(o.key, o.itemCategory ?? 4, o.burden ?? 'household', o.amount ?? 101500, o.payment ?? 'bank_transfer', o.fromAssetId ?? null, o.day, o.nextOn, o.ended ? '2026-01-02T00:00:00Z' : null, user.id)
    .run()
  return (await DB.prepare('SELECT id FROM recurring_entries WHERE client_request_id = ?').bind(o.key).first<{ id: number }>())!.id
}

/** 登録から作った支出と商品(日付の順)。形は今の列の名前(statementRowsInDb と同じ考え) */
export async function recurringMade(recurringId: number) {
  const { results } = await DB.prepare(
    `SELECT e.occurred_on AS spent_on, e.store_name, e.payment_method, e.origin, i.category_id, i.burden, i.amount FROM entries e JOIN items i ON i.entry_id = e.id
     WHERE e.recurring_id = ? ORDER BY e.occurred_on`,
  )
    .bind(recurringId)
    .all<{ spent_on: string; store_name: string; payment_method: string; origin: string; category_id: number; burden: string; amount: number }>()
  return results
}

/** 登録から作った支出の数(商品の有無によらない) */
export async function recurringExpenseCount(recurringId: number) {
  return (await DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE recurring_id = ?').bind(recurringId).first<{ n: number }>())!.n
}

/** 登録の次に作る日(止めた登録も読む。読む口は止めていない登録だけ) */
export async function recurringNextOn(recurringId: number) {
  return (await DB.prepare('SELECT next_on FROM recurring_entries WHERE id = ?').bind(recurringId).first<{ next_on: string }>())!.next_on
}

/** 登録の次に作る日を書き換える(Cron が進めた・作った日に戻した状態。口は今日より前を断る) */
export async function setRecurringNextOn(recurringId: number, nextOn: string, updatedAt?: string) {
  await DB.prepare('UPDATE recurring_entries SET next_on = ?, updated_at = COALESCE(?, updated_at) WHERE id = ?').bind(nextOn, updatedAt ?? null, recurringId).run()
}

/** 登録を止めた時刻を書く(Cron が読んだ後に止められた状態。口では同時に起こせない) */
export async function endRecurring(recurringId: number, endedAt: string) {
  await DB.prepare('UPDATE recurring_entries SET ended_at = ? WHERE id = ?').bind(endedAt, recurringId).run()
}

/** 登録の名前を書き換える(下の失敗のトリガーに当てるため) */
export async function renameRecurring(recurringId: number, name: string) {
  await DB.prepare('UPDATE recurring_entries SET name = ? WHERE id = ?').bind(name, recurringId).run()
}

/** 登録の商品カテゴリを書き換える(口を通さずに、表のトリガーが断るかを確かめる) */
export async function setRecurringItemCategory(recurringId: number, itemCategoryId: number) {
  await DB.prepare('UPDATE recurring_entries SET category_id = ? WHERE id = ?').bind(itemCategoryId, recurringId).run()
}

/** 名前が FAILING_ITEM_NAME の商品を書くと失敗するトリガーを、fn の間だけ置く(途中の書き込みの失敗を起こす) */
export const FAILING_ITEM_NAME = 'こわれる'
export async function withFailingItems<T>(fn: () => Promise<T>) {
  await DB.prepare(`CREATE TRIGGER test_items_fail BEFORE INSERT ON items WHEN NEW.name = '${FAILING_ITEM_NAME}' BEGIN SELECT RAISE(ABORT, 'boom'); END`).run()
  try {
    return await fn()
  } finally {
    await DB.prepare('DROP TRIGGER test_items_fail').run()
  }
}

/** 明細の取り込みが作った支出を消し、明細データの行を自由に戻す(口は明細データから作った支出を消させない) */
export async function deleteStatementPurchases() {
  await DB.prepare("DELETE FROM entries WHERE origin = 'statement_purchase'").run()
}

/**
 * 「未分類」の役の行が無い状態を、fn の間だけ作る(消すのはトリガーが止める = 起きない作りなので、試しの間だけトリガーを外す)。
 * トリガーは外す前の本文(sqlite_master)で作り直す(移行の本文を写さない)
 */
export async function withoutUncategorized<T>(fn: () => Promise<T>) {
  const row = (await DB.prepare("SELECT category_id FROM system_categories WHERE role = 'uncategorized'").first<{ category_id: number }>())!
  const trigger = (await DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'system_categories_no_delete'").first<{ sql: string }>())!
  try {
    await DB.prepare('DROP TRIGGER system_categories_no_delete').run()
    await DB.prepare("DELETE FROM system_categories WHERE role = 'uncategorized'").run()
    return await fn()
  } finally {
    // 消した行が無いときだけ戻す(消す前に失敗した = 行が残っている)。ほかの理由で入らなければ投げる
    const left = await DB.prepare("SELECT 1 FROM system_categories WHERE role = 'uncategorized'").first()
    if (!left) await DB.prepare("INSERT INTO system_categories (role, category_id) VALUES ('uncategorized', ?)").bind(row.category_id).run()
    await DB.prepare('DROP TRIGGER IF EXISTS system_categories_no_delete').run()
    await DB.prepare(trigger.sql).run()
  }
}

/** 「未分類」の役の行を消す(トリガーが断るかを確かめる) */
export async function deleteUncategorizedRole() {
  await DB.prepare("DELETE FROM system_categories WHERE role = 'uncategorized'").run()
}

/** 整合の確かめ: どの明細データからも指されない未登録の支出の数と、商品の無い支出の数(どちらも 0 のはず) */
export async function integrityCounts() {
  const orphan = await DB.prepare(
    "SELECT count(*) AS n FROM entries e WHERE e.origin = 'statement_purchase' AND NOT EXISTS (SELECT 1 FROM statement_rows c WHERE c.entry_id = e.id)",
  ).first<{ n: number }>()
  const noItems = await DB.prepare("SELECT count(*) AS n FROM entries e WHERE e.kind = 'expense' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.entry_id = e.id)").first<{ n: number }>()
  return { orphanStatementPurchases: orphan!.n, expensesWithoutItems: noItems!.n }
}

/** 商品カテゴリと月の予算の行の数(額が NULL の行も数える。予算の読む口は NULL の行と行の無いことを分けない) */
export async function budgetRowCount(itemCategoryIds: number[], fromMonth: string) {
  return (
    await DB.prepare('SELECT count(*) AS n FROM budgets WHERE category_id IN (SELECT value FROM json_each(?)) AND from_month = ?')
      .bind(JSON.stringify(itemCategoryIds), fromMonth)
      .first<{ n: number }>()
  )!.n
}

/** 文を移行を当てた D1 にコンパイルさせる(EXPLAIN は文を実行しない)。`?` の数だけ NULL を渡すので、値の数の誤りも落ちる。誤りの文を返す(通れば null) */
export async function explainError(sql: string): Promise<string | null> {
  const params = sql.split('?').length - 1
  try {
    await DB.prepare(`EXPLAIN ${sql}`)
      .bind(...Array<null>(params).fill(null))
      .all()
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** 商品カテゴリの並び(sort_order)を置く。並びを変える口は無い(2026-12-03 に外した)ので、並びで決まる規則(J8)のテストの準備だけに使う */
export async function setItemCategorySortOrder(id: number, sortOrder: number) {
  await DB.prepare('UPDATE item_categories SET sort_order = ? WHERE id = ?').bind(sortOrder, id).run()
}

/** 層の書く文を 1 つの tx で流す(層の文の守り・最後の守りを口を通さずに確かめるとき) */
export async function runWrites(...writes: Write[]) {
  await withHouseholdDb((db) => transactOk(db, (t) => t.run(...writes)))
}

/** 文の問い合わせの計画(EXPLAIN QUERY PLAN の detail の並び)。`?` の数だけ NULL を渡す */
export async function queryPlan(sql: string): Promise<string[]> {
  const params = sql.split('?').length - 1
  const { results } = await DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...Array<null>(params).fill(null))
    .all<{ detail: string }>()
  return results.map((r) => r.detail)
}

/** レシートに読み取りの結果をそのまま置く(段 7 の前の名前で保存した結果を作る。今の口は今の名前でしか書かない) */
export async function setStoredAiResult(receiptId: number, result: unknown) {
  await DB.prepare("UPDATE receipts SET ai_status = 'read', ai_result = ?, ai_model = 'test' WHERE id = ?").bind(JSON.stringify(result), receiptId).run()
}


/** 母の世帯の D1 に利用者を入れる(基盤 §3.3。世帯をまたぐ振り分けのテストだけが使う) */
export async function addMotherUser(email: string, displayName = email) {
  register(email, 'mother')
  await DB_MOTHER.prepare(
    "INSERT INTO users (email, display_name, created_at) VALUES (?, ?, '2026-11-15T00:00:00Z') ON CONFLICT (email) DO NOTHING",
  )
    .bind(email, displayName)
    .run()
}

/** 母の世帯の D1 を空にする(CLEAR_ORDER の表と利用者。子の表が先。CLEAR_ORDER の外の表に行を作るテストでは使えない) */
export async function clearMotherHousehold() {
  for (const [email, household] of registeredHouseholds) if (household === 'mother') registeredHouseholds.delete(email)
  await DB_MOTHER.batch([...CLEAR_ORDER, 'assets', 'users'].map((t) => DB_MOTHER.prepare(`DELETE FROM ${t}`)))
}

/** 明細データの自然な鍵(取り込み先と行の鍵。読む口に出ない。層の書く文を runWrites で直接流すテストが使う) */
export async function statementRowKey(statementRowId: number) {
  const r = (await DB.prepare('SELECT source, row_key FROM statement_rows WHERE id = ?').bind(statementRowId).first<{ source: string; row_key: string }>())!
  return { source: r.source, rowKey: r.row_key }
}

/**
 * 口が読んでから書くまでの割り込みを作る: テストの間だけトリガー(本文 body。例 = `BEFORE UPDATE OF entry_id ON statement_rows … BEGIN SELECT RAISE(IGNORE); END`)を置き、
 * fn の後に必ず外す(口では書く前の割り込みを起こせない。データと照合の表 VR の書く時の照らしを口から通すため)
 */
export async function withInterrupt<T>(trigger: string, fn: () => Promise<T>): Promise<T> {
  await DB.prepare(`CREATE TRIGGER test_interrupt ${trigger}`).run()
  try {
    return await fn()
  } finally {
    await DB.prepare('DROP TRIGGER IF EXISTS test_interrupt').run()
  }
}

/** 消した・直した支出の前の内容(表 EH。読む API は無い = 戻すのは手順)。古い順 */
export async function entryHistoryRows() {
  const { results } = await DB.prepare('SELECT entry_id, action, via, done_by, done_at, snapshot FROM entry_history ORDER BY id').all<{
    entry_id: number
    action: string
    via: string
    done_by: number | null
    done_at: string
    snapshot: string
  }>()
  return results.map((r) => ({ ...r, snapshot: JSON.parse(r.snapshot) as Record<string, unknown> }))
}

/** 内訳の無い家計の口座の残高の行を 1 つ入れる(移行 0015 の前に入れた行。今の口は内訳と一緒にしか入れない = 表 AB の AB1) */
export async function seedBareHouseholdBalance(recordedOn: string, amount: number) {
  await DB.prepare(
    `INSERT INTO asset_balances (asset_id, recorded_on, amount, registered_by, created_at)
     VALUES ((SELECT id FROM assets WHERE kind = 'wallet' AND owner_id IS NULL), ?, ?, (SELECT MIN(id) FROM users), '2026-11-26T00:00:00Z')`,
  )
    .bind(recordedOn, amount)
    .run()
}

/** 特別費を振込の外で精算済みにする(口は無い。Claude が本番の手順で入れる = 表 TS) */
export async function seedExtraSettlement(entryId: number, settledOn: string) {
  await DB.prepare("INSERT INTO extra_settlements (entry_id, settled_on, created_at) VALUES (?, ?, '2026-11-27T00:00:00Z')").bind(entryId, settledOn).run()
}

/** 精算済みの印の付いた支出の id(読む口が無い = 表 TS) */
export async function extraSettlementIds() {
  const { results } = await DB.prepare('SELECT entry_id FROM extra_settlements ORDER BY entry_id').all<{ entry_id: number }>()
  return results.map((r) => r.entry_id)
}

/**
 * 世帯の DO の表に直に文を流す(基盤 §9。DO の中のアプリが無い S2.5a の間の準備と、器の表の確かめ)。1 つの tx で流し、最後の文の行を返す。
 * DO の起動(取り込み・移行)の後に流れる(起動が失敗しても流れる = 何も作らないことの確かめに使う)
 */
export async function inStore(name: string, ...statements: string[]): Promise<Record<string, unknown>[]> {
  const { env, runInDurableObject } = await import('cloudflare:test')
  const { tx } = await import('../worker/db/run')
  const { checkForeignKeys } = await import('../worker/db/store')
  // API の外で SQL を流すので、出る前に外部キーを確かめる(基盤 §9.2 の R4。違反が残ると DO は黙って前の状態へ戻す)
  return runInDurableObject(env.HOUSEHOLD.getByName(name), (_i, state) =>
    tx(state.storage, (db) => {
      const rows = statements.reduce<Record<string, unknown>[]>((_prev, s) => db.query(s), [])
      checkForeignKeys(db)
      return rows
    }),
  )
}
