// 比べるスクリプト(migrate.check.mjs)の確かめの一覧: 移行の前(before)と後(after)で同じ行の並びになるはずの問い合わせと、移行ごとの確かめ(EXTRA)。
// 移行を足すたびに、その移行の前後の表の名前で書き直す(今は 0010・0011 = 消した記録の id を使い回さない表への作り直し。表の名前と列は変えない)

/** 作り直した表(名前と列は同じ。行は全部同じはず) */
const REBUILT = ['receipts', 'receipt_images', 'entries', 'statement_rows', 'items', 'entry_adjustments', 'match_rejections', 'no_statement_acks', 'diff_acks', 'stock_moves']
/** 触らない表 */
const UNTOUCHED = [
  'users',
  'item_categories',
  'item_category_kinds',
  'entry_origins',
  'entry_kinds',
  'budgets',
  'system_categories',
  'payment_methods',
  'assets',
  'asset_kinds',
  'statement_sources',
  'statement_imports',
  'recurring_entries',
  'stock_items',
  'push_subscriptions',
  'contribution_amounts',
  'contribution_payments',
  'ai_read_states',
  'ai_error_kinds',
]
/** 番号を使い回さない表(AUTOINCREMENT にした表) */
const NOT_REUSED = ['receipts', 'entries', 'stock_moves']

const same = (name, sql) => ({ name, before: sql, after: sql })

export const CHECKS = [
  ...UNTOUCHED.map((t) => same(t, `SELECT * FROM ${t}`)),
  ...REBUILT.map((t) => same(t, `SELECT * FROM ${t}`)),
  // 導く値(データと照合 §1.0)
  same(
    '支出の額・紐づけの数・差',
    `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
            (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  ),
  same('在庫の数', 'SELECT s.id, COALESCE((SELECT SUM(stock_quantity) FROM items WHERE stock_item_id = s.id), 0) + COALESCE((SELECT SUM(delta) FROM stock_moves WHERE stock_item_id = s.id), 0) FROM stock_items s'),
  same('月ごと・商品カテゴリごとの額', 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2'),
  // 表・索引・トリガーの定義が同じ(作り直した表の違いは、id の AUTOINCREMENT と、receipts の送信の ID の一意を名前の付いた索引にしたことだけ。
  // 後の側でその 2 つを前の書き方に戻して比べる。名前の付いた索引そのものは EXTRA で確かめる)
  {
    name: '定義',
    before: `SELECT type, name, tbl_name, replace(replace(sql, ' AUTOINCREMENT', ''), 'client_request_id TEXT NOT NULL UNIQUE,', 'client_request_id TEXT NOT NULL,') FROM sqlite_master
             WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
    after: `SELECT type, name, tbl_name, replace(sql, ' AUTOINCREMENT', '') FROM sqlite_master
            WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name <> 'receipts_client_request_id'`,
  },
]

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA = {
  before: (db) => Object.fromEntries(NOT_REUSED.map((t) => [t, db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${t}`).get().m])),
  after: (db, maxBefore) => {
    const problems = []
    const lines = []
    for (const t of NOT_REUSED) {
      const seq = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(t)?.seq
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)?.sql
      if (sql === undefined) {
        problems.push(`${t}: 表が無い`)
        continue
      }
      if (!/id INTEGER PRIMARY KEY AUTOINCREMENT/.test(sql)) problems.push(`${t}: AUTOINCREMENT でない`)
      if (seq !== maxBefore[t] + 1000000) problems.push(`${t}: 次の番号の元が ${seq}(前の最大 ${maxBefore[t]} + 1000000 のはず)`)
      else lines.push(`${t}\t次の番号は ${seq + 1} から(前の最大 ${maxBefore[t]})`)
    }
    // receipts の送信の ID の一意(表の定義から名前の付いた索引へ移した)
    const unique = db.prepare("SELECT \"unique\" AS u FROM pragma_index_list('receipts') WHERE name = 'receipts_client_request_id'").get()
    const cols = db.prepare("SELECT name FROM pragma_index_info('receipts_client_request_id')").all().map((r) => r.name)
    if (unique?.u !== 1 || cols.join() !== 'client_request_id') problems.push(`receipts_client_request_id が client_request_id の一意の索引でない(${JSON.stringify({ unique, cols })})`)
    else lines.push('receipts_client_request_id\tclient_request_id の一意の索引')
    const old = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%\\_old' ESCAPE '\\'").all()
    if (old.length > 0) problems.push(`古い表が残っている: ${old.map((o) => o.name).join(', ')}`)
    else lines.push('古い表(_old)\t残っていない')
    return { problems, lines }
  },
}
