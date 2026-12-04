// 比べるスクリプト(scripts/migrate.check.mjs)の確かめの一覧: 移行の前と後で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器のテーブル(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後のテーブルの名前で書き直す(今は 0020 = 在庫を消す。items を作り直し、在庫の 2 つのテーブルを消し、残した JSON から在庫の 2 つを外す。
// 0021 = todos に memo を足す(列を足すだけ。同じ版で出すので一緒に当てる。memo を外して前後を比べ、後で memo が全部 NULL かを確かめる))
import type { DatabaseSync } from 'node:sqlite'
import type { Check, CheckList } from './migrate-compare'

/** この一覧が一緒に確かめる続きの移行(写しが当て済みか、後に一覧に無い移行が残れば、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATIONS = ['0020_drop_stock', '0021_todo_memo']

/** 消すテーブル */
const DROPPED = ['stock_items', 'stock_moves']
/** 作り直すテーブル(残す列だけを比べる) */
const REBUILT = 'items'
const ITEM_COLUMNS = ['id', 'entry_id', 'entry_kind', 'position', 'name', 'category_id', 'tax_rate', 'base_amount', 'amount']
/** JSON の中から在庫の 2 つを外すテーブルと列 */
const JSON_COLUMNS = [
  ['receipts', 'ai_result'],
  ['entry_history', 'snapshot'],
] as const
const STOCK_KEYS = ['stockItemId', 'stockQuantity']
/** 足す列(0021。前後の比べから外し、後で全部 NULL かを確かめる) */
const ADDED_TABLE = 'todos'
const ADDED_COLUMN = 'memo'
/** 足した列の定義の文の切れ端(CREATE TABLE の文の最後に足される) */
const ADDED_SQL = /,\s*memo TEXT CHECK \(memo IS NULL OR length\(memo\) BETWEEN 1 AND 1000\)/
/** 触らないテーブルから外す物(器のテーブルは internal で外す。sqlite_sequence は別に比べる) */
const CHANGED: readonly string[] = [...DROPPED, REBUILT, ...JSON_COLUMNS.map(([t]) => t), 'sqlite_sequence']

/** SQL の IN (…) に書く名前の並び(名前はこのファイルの定数だけ) */
const sqlList = (names: readonly string[]) => names.map((n) => `'${n}'`).join(', ')
const rows = (db: DatabaseSync, sql: string, ...params: string[]) => db.prepare(sql).all(...params)
const tables = (db: DatabaseSync, exclude: readonly string[]) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name")
    .map((r) => String(r.name))
    .filter((n) => !exclude.includes(n))

/** 触らないテーブルの全部の行(テーブルの名前を頭に付ける) */
const untouched = (internal: readonly string[]) => (db: DatabaseSync) =>
  tables(db, [...internal, ...CHANGED]).flatMap((t) =>
    rows(db, `SELECT * FROM ${t}`).map((r) => {
      const row: Record<string, unknown> = { t, ...r }
      if (t === ADDED_TABLE) delete row[ADDED_COLUMN]
      return row
    }),
  )

/**
 * 作り直すテーブルとその索引の定義の文(CREATE TABLE の文に列・CHECK・外部キー・一意・STRICT が全部入る)。前の文から在庫の行(1 行に 1 つの列か制約で書いてある = 移行 0010)を外し、
 * 空白と名前の引用符を揃えると、後の文と同じになるはず。在庫の列に付いた索引は前の側だけにあるので外す
 */
const definitionOf = (db: DatabaseSync) =>
  rows(db, 'SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL', REBUILT)
    .map((r) => ({
      ...r,
      sql: String(r.sql)
        .split('\n')
        .filter((l) => !/stock/i.test(l))
        .join(' ')
        .replaceAll(`"${REBUILT}"`, REBUILT)
        .replace(/\s+/g, ' ')
        .replace(/\( /g, '(')
        .replace(/ \)/g, ')')
        .trim(),
    }))
    .filter((r) => r.sql !== '')

/** JSON の列の items[] から在庫の 2 つを外した形(前後の両方に掛け、同じ並べ方の JSON の文字にする。後に在庫の 2 つが残っていないかは EXTRA が別に確かめる)。JSON でない値はそのまま */
const stripped = (table: string, column: string) => (db: DatabaseSync) =>
  rows(db, `SELECT * FROM ${table}`).map((r) => {
    const v = r[column]
    if (typeof v !== 'string') return r
    let o: unknown
    try {
      o = JSON.parse(v)
    } catch {
      return r
    }
    if (o && typeof o === 'object' && 'items' in o && Array.isArray(o.items))
      o.items = o.items.map((i: unknown) => (i && typeof i === 'object' ? Object.fromEntries(Object.entries(i).filter(([k]) => !STOCK_KEYS.includes(k))) : i))
    return { ...r, [column]: JSON.stringify(o) }
  })

/** テーブル・索引・トリガーの定義(器のテーブルと、作り直す・消すテーブルに付く物を除く) */
const definitions = (internal: readonly string[]) => (db: DatabaseSync) =>
  rows(
    db,
    `SELECT type, name, tbl_name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_'
       AND NOT (type = 'table' AND name IN (${sqlList(internal)}))
       AND tbl_name NOT IN (${sqlList([REBUILT, ...DROPPED])})`,
  ).map((r) => (r.type === 'table' && r.name === ADDED_TABLE ? { ...r, sql: String(r.sql).replace(ADDED_SQL, '') } : r))

/** 確かめの一覧(internal = 器のテーブルの名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal: readonly string[]): Check[] => [
  { name: '触らないテーブル(全部の行)', query: untouched(internal) },
  { name: `${REBUILT}(残す列)`, query: `SELECT ${ITEM_COLUMNS.join(', ')} FROM ${REBUILT}` },
  { name: `${REBUILT} の定義`, query: definitionOf },
  ...JSON_COLUMNS.map(([t, c]) => ({ name: `${t}(${c} から在庫の 2 つを外した形)`, query: stripped(t, c) })),
  // 番号の続き(消すテーブルの行は SQLite が sqlite_sequence から外すので、比べから除く)
  {
    name: 'sqlite_sequence',
    query: (db) => (rows(db, "SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0 ? rows(db, `SELECT * FROM sqlite_sequence WHERE name NOT IN (${sqlList(DROPPED)})`) : []),
  },
  // 導く値(データと照合 §1.0)
  {
    name: '支出の額・紐づけの数・差',
    query: `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
            (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  },
  { name: '月ごと・商品カテゴリごとの額', query: 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2' },
  // 作り直す・消すテーブルのほかの定義は同じ
  { name: '定義', query: definitions(internal) },
]

/** 違えば problems、同じなら lines に足す */
const expectSame = (out: { problems: string[]; lines: string[] }, label: string, got: string | number, want: string | number) => {
  if (got !== want) out.problems.push(`${label}: ${got}(期待 ${want})`)
  else out.lines.push(`${label}\t${got}`)
}

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA: CheckList<{ stockRows: string }>['EXTRA'] = {
  before: (db) => ({ stockRows: DROPPED.map((t) => `${t} ${String(rows(db, `SELECT COUNT(*) AS n FROM ${t}`)[0]?.n)} 行`).join('・') }),
  after: (db, remembered) => {
    const out = { problems: [] as string[], lines: [`消したテーブルの前の行: ${remembered.stockRows}`] }
    expectSame(out, '残っている消すテーブル', rows(db, `SELECT name FROM sqlite_master WHERE name IN (${sqlList(DROPPED)})`).map((r) => String(r.name)).join(',') || '無い', '無い')
    expectSame(out, `${REBUILT} の列`, rows(db, `SELECT name FROM pragma_table_info('${REBUILT}') ORDER BY cid`).map((r) => String(r.name)).join(','), ITEM_COLUMNS.join(','))
    expectSame(out, `${REBUILT} の索引`, rows(db, `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${REBUILT}' AND sql IS NOT NULL ORDER BY name`).map((r) => String(r.name)).join(','), 'items_category_id')
    for (const [t, c] of JSON_COLUMNS) {
      const n = rows(
        db,
        `SELECT COUNT(*) AS n FROM ${t} WHERE CASE WHEN json_valid(${c}) THEN EXISTS (SELECT 1 FROM json_each(${t}.${c}, '$.items') AS j WHERE json_type(j.value, '$.stockItemId') IS NOT NULL OR json_type(j.value, '$.stockQuantity') IS NOT NULL) ELSE 0 END`,
      )[0]?.n
      expectSame(out, `${t}.${c} の在庫の 2 つが残る行`, Number(n), 0)
    }
    expectSame(out, `${ADDED_TABLE} の最後の列`, String(rows(db, `SELECT name FROM pragma_table_info('${ADDED_TABLE}') ORDER BY cid DESC LIMIT 1`)[0]?.name), ADDED_COLUMN)
    expectSame(out, `${ADDED_TABLE}.${ADDED_COLUMN} が NULL でない行`, Number(rows(db, `SELECT COUNT(*) AS n FROM ${ADDED_TABLE} WHERE ${ADDED_COLUMN} IS NOT NULL`)[0]?.n), 0)
    return out
  },
}
