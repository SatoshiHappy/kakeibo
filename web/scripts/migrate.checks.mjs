// 比べるスクリプト(migrate.check.mjs)の確かめの一覧: 移行の前(before)と後(after)で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器の表(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後の表の名前で書き直す(今は 0020 = 在庫を消す。items を作り直し、在庫の 2 つの表を消し、残した JSON から在庫の 2 つを外す)

/** この一覧が確かめる移行(写しがこの移行を当て済みなら、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATION = '0020_drop_stock'

/** 消す表 */
const DROPPED = ['stock_items', 'stock_moves']
/** 作り直す表(残す列だけを比べる) */
const REBUILT = 'items'
const ITEM_COLUMNS = ['id', 'entry_id', 'entry_kind', 'position', 'name', 'category_id', 'tax_rate', 'base_amount', 'amount']
/** JSON の中から在庫の 2 つを外す表と列 */
const JSON_COLUMNS = [
  ['receipts', 'ai_result'],
  ['entry_history', 'snapshot'],
]
const STOCK_KEYS = ['stockItemId', 'stockQuantity']
/** 触らない表から外す物(器の表は internal で外す。sqlite_sequence は別に比べる) */
const CHANGED = [...DROPPED, REBUILT, ...JSON_COLUMNS.map(([t]) => t), 'sqlite_sequence']

const same = (name, sql) => ({ name, before: sql, after: sql })
const tables = (db, exclude) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name")
    .all()
    .map((r) => r.name)
    .filter((n) => !exclude.includes(n))

/** 前の写しにあった表(写しに 0020 より前の移行が残っていれば、その移行が足す表と行は比べない)。一覧の最初の確かめの before が覚える */
let tablesBefore = []
/** 触らない表の全部の行(表の名前を頭に付ける) */
const untouched = (internal) => ({
  name: '触らない表(全部の行)',
  before: (db) => {
    tablesBefore = tables(db, [])
    return rowsOf(db, tables(db, [...internal, ...CHANGED]))
  },
  after: (db) => rowsOf(db, tablesBefore.filter((t) => ![...internal, ...CHANGED].includes(t))),
})
const rowsOf = (db, ts) => ts.flatMap((t) => db.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ t, ...r })))

/** 表の定義の中の CHECK (…) を、括弧の釣り合いで切り出す */
const checksOf = (sql) => {
  const out = []
  for (let i = sql.indexOf('CHECK'); i >= 0; i = sql.indexOf('CHECK', i + 1)) {
    let depth = 0
    let j = sql.indexOf('(', i)
    const start = j
    for (; j < sql.length; j++) {
      if (sql[j] === '(') depth++
      else if (sql[j] === ')' && --depth === 0) break
    }
    out.push(sql.slice(start, j + 1).replace(/\s+/g, ' '))
  }
  return out
}
const isStock = (text) => /stock/i.test(String(text))
/** 作り直す表の形(列の型・NOT NULL・既定・主キー、外部キーと消したときの動き、索引と一意、CHECK、STRICT)。在庫の列に関わる物は前の側から外して比べる */
const shapeOf = (db) => {
  const t = REBUILT
  const sql = db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('table', t)?.sql ?? ''
  const cols = db.prepare(`SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo('${t}')`).all().filter((c) => !isStock(c.name)).map((c) => ({ k: 'col', ...c }))
  const fks = db.prepare(`SELECT "table", "from", "to", on_update, on_delete, "match" FROM pragma_foreign_key_list('${t}')`).all().filter((f) => !isStock(f.from)).map((f) => ({ k: 'fk', ...f }))
  const idx = db
    .prepare(`SELECT name, "unique", origin, partial FROM pragma_index_list('${t}')`)
    .all()
    .map((i) => ({ k: 'index', name: i.origin === 'c' ? i.name : '', unique: i.unique, origin: i.origin, partial: i.partial, cols: db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map((c) => c.name).join(',') }))
    .filter((i) => !isStock(i.cols))
  const strict = db.prepare('SELECT strict FROM pragma_table_list WHERE name = ?').get(t)?.strict
  return [...cols, ...fks, ...idx, ...checksOf(sql).filter((c) => !isStock(c)).map((c) => ({ k: 'check', c })), { k: 'strict', strict }]
}

/** JSON の列の items[] から在庫の 2 つを外した形(前は外して、後はそのまま。どちらも同じ並べ方の JSON の文字にする)。JSON でない値はそのまま */
const stripped = (table, column) => (db) =>
  db.prepare(`SELECT * FROM ${table}`).all().map((r) => {
    const v = r[column]
    if (typeof v !== 'string') return r
    let o
    try {
      o = JSON.parse(v)
    } catch {
      return r
    }
    if (o && Array.isArray(o.items)) o.items = o.items.map((i) => (i && typeof i === 'object' ? Object.fromEntries(Object.entries(i).filter(([k]) => !STOCK_KEYS.includes(k))) : i))
    return { ...r, [column]: JSON.stringify(o) }
  })

/** 表・索引・トリガーの定義(器の表と、作り直す・消す表に付く物を除く) */
const definitions = (internal) =>
  `SELECT type, name, tbl_name, sql FROM sqlite_master
   WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_'
     AND NOT (type = 'table' AND name IN (${internal.map((n) => `'${n}'`).join(', ')}))
     AND tbl_name NOT IN (${[REBUILT, ...DROPPED].map((n) => `'${n}'`).join(', ')})`

const definitionsOfTablesBefore = (internal) => {
  const rows = (db) => db.prepare(definitions(internal)).all()
  return { name: '定義', before: rows, after: (db) => rows(db).filter((x) => tablesBefore.includes(x.tbl_name)) }
}

/** 確かめの一覧(internal = 器の表の名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal) => [
  untouched(internal),
  same(`${REBUILT}(残す列)`, `SELECT ${ITEM_COLUMNS.join(', ')} FROM ${REBUILT}`),
  same(`${REBUILT} の形`, shapeOf),
  ...JSON_COLUMNS.map(([t, c]) => same(`${t}(${c} から在庫の 2 つを外した形)`, stripped(t, c))),
  // 番号の続き(消す表の行は SQLite が sqlite_sequence から外すので、比べから除く)
  same('sqlite_sequence', (db) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()
      ? db.prepare(`SELECT * FROM sqlite_sequence WHERE name NOT IN (${DROPPED.map((n) => `'${n}'`).join(', ')})`).all().filter((r) => tablesBefore.includes(r.name))
      : [],
  ),
  // 導く値(データと照合 §1.0)
  same(
    '支出の額・紐づけの数・差',
    `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
            (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  ),
  same('月ごと・商品カテゴリごとの額', 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2'),
  // 作り直す・消す表のほかの定義は同じ(前にあった表の定義だけを比べる)
  definitionsOfTablesBefore(internal),
]

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA = {
  before: (db) => ({ stockRows: DROPPED.map((t) => `${t} ${db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n} 行`).join('・') }),
  after: (db, remembered) => {
    const problems = []
    const lines = [`消した表の前の行: ${remembered.stockRows}`]
    const left = db.prepare(`SELECT name FROM sqlite_master WHERE name IN (${DROPPED.map((n) => `'${n}'`).join(', ')})`).all()
    if (left.length > 0) problems.push(`消す表が残っている: ${left.map((r) => r.name).join(', ')}`)
    else lines.push(`${DROPPED.join('・')}\t無い`)
    const cols = db.prepare(`SELECT name FROM pragma_table_info('${REBUILT}') ORDER BY cid`).all().map((r) => r.name).join(',')
    if (cols !== ITEM_COLUMNS.join(',')) problems.push(`${REBUILT} の列: ${cols}(期待 ${ITEM_COLUMNS.join(',')})`)
    else lines.push(`${REBUILT} の列\t${cols}`)
    const idx = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${REBUILT}' AND sql IS NOT NULL ORDER BY name`).all().map((r) => r.name).join(',')
    if (idx !== 'items_category_id') problems.push(`${REBUILT} の索引: ${idx}(期待 items_category_id)`)
    else lines.push(`${REBUILT} の索引\t${idx}`)
    for (const [t, c] of JSON_COLUMNS) {
      const n = db
        .prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE CASE WHEN json_valid(${c}) THEN EXISTS (SELECT 1 FROM json_each(${t}.${c}, '$.items') AS j WHERE json_type(j.value, '$.stockItemId') IS NOT NULL OR json_type(j.value, '$.stockQuantity') IS NOT NULL) ELSE 0 END`)
        .get().n
      if (n !== 0) problems.push(`${t}.${c} に在庫の 2 つが残る行: ${n}`)
      else lines.push(`${t}.${c}\t在庫の 2 つが残る行は 0`)
    }
    return { problems, lines }
  },
}
