// 比べるスクリプト(migrate.check.mjs)の確かめの一覧: 移行の前(before)と後(after)で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器の表(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後の表の名前で書き直す(今は 0020 = 在庫を消す。items を作り直し、在庫の 2 つの表を消し、残した JSON から在庫の 2 つを外す)

/** この一覧が一緒に確かめる続きの移行(写しが当て済みか、後に一覧に無い移行が残れば、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATIONS = ['0020_drop_stock']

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

/** 触らない表の全部の行(表の名前を頭に付ける) */
const untouched = (internal) => (db) => tables(db, [...internal, ...CHANGED]).flatMap((t) => db.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ t, ...r })))

/**
 * 作り直す表とその索引の定義の文(CREATE TABLE の文に列・CHECK・外部キー・一意・STRICT が全部入る)。前の文から在庫の行(1 行に 1 つの列か制約で書いてある = 移行 0010)を外し、
 * 空白と名前の引用符を揃えると、後の文と同じになるはず。在庫の列に付いた索引は前の側だけにあるので外す
 */
const definitionOf = (db) =>
  db
    .prepare('SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL')
    .all(REBUILT)
    .map((r) => ({ ...r, sql: r.sql.split('\n').filter((l) => !/stock/i.test(l)).join(' ').replaceAll(`"${REBUILT}"`, REBUILT).replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim() }))
    .filter((r) => r.sql !== '')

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

/** 確かめの一覧(internal = 器の表の名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal) => [
  same('触らない表(全部の行)', untouched(internal)),
  same(`${REBUILT}(残す列)`, `SELECT ${ITEM_COLUMNS.join(', ')} FROM ${REBUILT}`),
  same(`${REBUILT} の定義`, definitionOf),
  ...JSON_COLUMNS.map(([t, c]) => same(`${t}(${c} から在庫の 2 つを外した形)`, stripped(t, c))),
  // 番号の続き(消す表の行は SQLite が sqlite_sequence から外すので、比べから除く)
  same('sqlite_sequence', (db) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get()
      ? db.prepare(`SELECT * FROM sqlite_sequence WHERE name NOT IN (${DROPPED.map((n) => `'${n}'`).join(', ')})`).all()
      : [],
  ),
  // 導く値(データと照合 §1.0)
  same(
    '支出の額・紐づけの数・差',
    `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
            (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  ),
  same('月ごと・商品カテゴリごとの額', 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2'),
  // 作り直す・消す表のほかの定義は同じ
  same('定義', definitions(internal)),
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
