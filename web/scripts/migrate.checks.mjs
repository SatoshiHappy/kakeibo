// 比べるスクリプト(migrate.check.mjs)の確かめの一覧: 移行の前(before)と後(after)で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器の表(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後の表の名前で書き直す(今は 0012 = 消した・直した支出の前の内容のテーブルを足すだけ。既にあるテーブルは触らない)

/** この一覧が確かめる移行(写しがこの移行を当て済みなら、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATION = '0012_entry_history'

/** 触らない表(全部) */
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
  'statement_rows',
  'recurring_entries',
  'stock_items',
  'stock_moves',
  'push_subscriptions',
  'contribution_amounts',
  'contribution_payments',
  'ai_read_states',
  'ai_error_kinds',
  'receipts',
  'receipt_images',
  'entries',
  'items',
  'entry_adjustments',
  'match_rejections',
  'no_statement_acks',
  'diff_acks',
]
/** 0012 で足す表と索引(定義の比べから外し、EXTRA で確かめる) */
const ADDED = ['entry_history_actions', 'entry_history_vias', 'entry_history', 'entry_history_entry_id']

const same = (name, sql) => ({ name, before: sql, after: sql })
/** 表・索引・トリガーの定義(器の表 = internal の 3 つの表そのものは除く。ほかの物は家族の記録と同じに比べる) */
const definitions = (exclude, internal) =>
  `SELECT type, name, tbl_name, sql FROM sqlite_master
   WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_'
     AND NOT (type = 'table' AND name IN (${internal.map((n) => `'${n}'`).join(', ')}))${exclude.map((n) => ` AND name <> '${n}'`).join('')}`

/** 確かめの一覧(internal = 器の表の名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal) => [
  ...UNTOUCHED.map((t) => same(t, `SELECT * FROM ${t}`)),
  // 番号の続き(AUTOINCREMENT の表がまだ無い写しには sqlite_sequence の表が無い = 0 行)
  same('sqlite_sequence', (db) => (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get() ? db.prepare('SELECT * FROM sqlite_sequence').all() : [])),
  // 導く値(データと照合 §1.0)
  same(
    '支出の額・紐づけの数・差',
    `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
            (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  ),
  same('在庫の数', 'SELECT s.id, COALESCE((SELECT SUM(stock_quantity) FROM items WHERE stock_item_id = s.id), 0) + COALESCE((SELECT SUM(delta) FROM stock_moves WHERE stock_item_id = s.id), 0) FROM stock_items s'),
  same('月ごと・商品カテゴリごとの額', 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2'),
  // 既にある表・索引・トリガーの定義は同じ(足した表と索引を除いて比べる)
  { name: '定義', before: definitions([], internal), after: definitions(ADDED, internal) },
]

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA = {
  before: (db) => ({ added: db.prepare(`SELECT name FROM sqlite_master WHERE name IN (${ADDED.map((n) => `'${n}'`).join(', ')})`).all().map((r) => r.name) }),
  after: (db, remembered) => {
    const problems = []
    const lines = []
    if (remembered.added.length > 0) problems.push(`移行の前から足す表がある: ${remembered.added.join(', ')}`)
    const codes = (t) => db.prepare(`SELECT code FROM ${t} ORDER BY code`).all().map((r) => r.code).join(',')
    const expect = [
      ['entry_history_actions', 'delete,set_item_category,update'],
      ['entry_history_vias', 'mcp,screen,system'],
    ]
    for (const [t, want] of expect) {
      const got = codes(t)
      if (got !== want) problems.push(`${t} の値: ${got}(期待 ${want})`)
      else lines.push(`${t}\t${got}`)
    }
    const n = db.prepare('SELECT COUNT(*) AS n FROM entry_history').get().n
    if (n !== 0) problems.push(`entry_history に行がある: ${n}`)
    else lines.push('entry_history\t0 行(足しただけ)')
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'entry_history_entry_id'").get()
    if (!idx) problems.push('entry_history_entry_id の索引が無い')
    const ai = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'entry_history'").get()?.sql ?? ''
    if (!ai.includes('AUTOINCREMENT')) problems.push('entry_history の id が AUTOINCREMENT でない')
    return { problems, lines }
  },
}
