// 比べるスクリプト(scripts/migrate.check.mjs)の確かめの一覧: 移行の前と後で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器のテーブル(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後のテーブルの名前で書き直す(今は 0022 = ToDo の通知を完了の通知に変える。todos を作り直して作成時の通知の 2 列を外し、
// 宛先の表 todo_recipients を落として同じ形で作り直す = 行は全部消える(2026-12-05 利用者の回答「全部消す」))
import type { DatabaseSync } from 'node:sqlite'
import type { Check, CheckList } from './migrate-compare'

/** この一覧が一緒に確かめる続きの移行(写しが当て済みか、後に一覧に無い移行が残れば、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATIONS = ['0022_todo_done_notice']

/** 作り直すテーブルと、外す列 */
const REBUILT = 'todos'
const DROPPED_COLUMNS = ['notify_at', 'notified_at']
/** 残す列(並びも保つ) */
const TODO_COLUMNS = ['id', 'title', 'category', 'due_on', 'priority', 'created_at', 'created_by', 'updated_at', 'done_at', 'done_by', 'memo']
/** 落として同じ形で作り直すテーブル(行は全部消える) */
const EMPTIED = 'todo_recipients'
/** 触らないテーブルから外す物(器のテーブルは internal で外す。sqlite_sequence は別に比べる) */
const CHANGED: readonly string[] = [REBUILT, EMPTIED, 'sqlite_sequence']

/** SQL の IN (…) に書く名前の並び(名前はこのファイルの定数だけ) */
const sqlList = (names: readonly string[]) => names.map((n) => `'${n}'`).join(', ')
const rows = (db: DatabaseSync, sql: string, ...params: string[]) => db.prepare(sql).all(...params)
const tables = (db: DatabaseSync, exclude: readonly string[]) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name")
    .map((r) => String(r.name))
    .filter((n) => !exclude.includes(n))

/** 触らないテーブルの全部の行(テーブルの名前を頭に付ける) */
const untouched = (internal: readonly string[]) => (db: DatabaseSync) => tables(db, [...internal, ...CHANGED]).flatMap((t) => rows(db, `SELECT * FROM ${t}`).map((r) => ({ t, ...r })))

/** 文の注釈(-- から行の終わり)を外し、空白と名前の引用符を揃える */
const normalize = (sql: string) =>
  sql
    .replace(/--[^\n]*/g, '')
    .replace(/"(\w+)"/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .trim()

/** 文の中の CHECK (…) を括弧の対で切り出す */
function checksOf(sql: string): string[] {
  const out: string[] = []
  for (let i = sql.indexOf('CHECK'); i >= 0; i = sql.indexOf('CHECK', i + 1)) {
    const open = sql.indexOf('(', i)
    let depth = 0
    for (let j = open; j < sql.length; j++) {
      if (sql[j] === '(') depth++
      else if (sql[j] === ')' && --depth === 0) {
        out.push(sql.slice(i, j + 1))
        break
      }
    }
  }
  return out
}

const mentions = (text: string, names: readonly string[]) => names.some((n) => text.includes(n))

/**
 * テーブルの形(列の型・NOT NULL・既定・主キー・外部キー・索引・CHECK・STRICT・AUTOINCREMENT)を行の並びにする。外す列とそれに触れる CHECK・索引は除く
 * (前の todos は ALTER TABLE ADD COLUMN で memo を足したので、CREATE の文の並びが後の文と違う。文そのものでなく形で比べる)
 */
const shapeOf = (table: string, dropped: readonly string[]) => (db: DatabaseSync) => {
  const sql = normalize(String(rows(db, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table)[0]?.sql ?? ''))
  return [
    ...rows(db, `SELECT cid, name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo('${table}') ORDER BY cid`)
      .filter((c) => !dropped.includes(String(c.name)))
      .map((c, at) => ({ part: 'column', at, name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk, hidden: c.hidden })),
    ...rows(db, `SELECT "table", "from", "to", on_update, on_delete, "match" FROM pragma_foreign_key_list('${table}')`).map((f) => ({ part: 'fk', ...f })),
    ...rows(db, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL", table)
      .filter((i) => !mentions(String(i.sql), dropped))
      .map((i) => ({ part: 'index', name: i.name, sql: normalize(String(i.sql)) })),
    ...checksOf(sql)
      .filter((c) => !mentions(c, dropped))
      .map((c) => ({ part: 'check', sql: c })),
    { part: 'flags', strict: sql.endsWith('STRICT'), autoincrement: sql.includes('AUTOINCREMENT') },
  ]
}

/** テーブル・索引・トリガーの定義(器のテーブルと、作り直すテーブルに付く物を除く) */
const definitions = (internal: readonly string[]) => (db: DatabaseSync) =>
  rows(
    db,
    `SELECT type, name, tbl_name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_'
       AND NOT (type = 'table' AND name IN (${sqlList(internal)}))
       AND tbl_name NOT IN (${sqlList([REBUILT, EMPTIED])})`,
  )

/** 確かめの一覧(internal = 器のテーブルの名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal: readonly string[]): Check[] => [
  { name: '触らないテーブル(全部の行)', query: untouched(internal) },
  { name: `${REBUILT}(残す列)`, query: `SELECT ${TODO_COLUMNS.join(', ')} FROM ${REBUILT}` },
  { name: `${REBUILT} の定義`, query: shapeOf(REBUILT, DROPPED_COLUMNS) },
  { name: `${EMPTIED} の定義`, query: shapeOf(EMPTIED, []) },
  // 番号の続き(作り直した todos も消した ToDo の番号を使い回さない)
  { name: 'sqlite_sequence', query: (db) => (rows(db, "SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0 ? rows(db, 'SELECT * FROM sqlite_sequence') : []) },
  // 作り直すテーブルのほかの定義は同じ
  { name: '定義', query: definitions(internal) },
]

/** 違えば problems、同じなら lines に足す */
const expectSame = (out: { problems: string[]; lines: string[] }, label: string, got: string | number, want: string | number) => {
  if (got !== want) out.problems.push(`${label}: ${got}(期待 ${want})`)
  else out.lines.push(`${label}\t${got}`)
}

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA: CheckList<{ recipients: number; notices: number }>['EXTRA'] = {
  before: (db) => ({
    recipients: Number(rows(db, `SELECT COUNT(*) AS n FROM ${EMPTIED}`)[0]?.n),
    notices: Number(rows(db, `SELECT COUNT(*) AS n FROM ${REBUILT} WHERE notify_at IS NOT NULL`)[0]?.n),
  }),
  after: (db, remembered) => {
    const out = { problems: [] as string[], lines: [`消した記録: 作成時の通知 ${remembered.notices} 件・宛先 ${remembered.recipients} 行`] }
    expectSame(out, `${REBUILT} の列`, rows(db, `SELECT name FROM pragma_table_info('${REBUILT}') ORDER BY cid`).map((r) => String(r.name)).join(','), TODO_COLUMNS.join(','))
    expectSame(out, `${REBUILT} の索引`, rows(db, `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${REBUILT}' AND sql IS NOT NULL ORDER BY name`).map((r) => String(r.name)).join(','), 'todos_done')
    expectSame(out, `${EMPTIED} の行`, Number(rows(db, `SELECT COUNT(*) AS n FROM ${EMPTIED}`)[0]?.n), 0)
    expectSame(out, '作り直しの途中のテーブル', rows(db, "SELECT name FROM sqlite_master WHERE name = 'todos_new'").length, 0)
    return out
  },
}
