// 比べるスクリプト(scripts/migrate.check.mjs)の確かめの一覧: 移行の前と後で同じ行の並びになるはずの問い合わせ(SQL の文か、手元の SQLite を受けて行を返す関数)と、移行ごとの確かめ(EXTRA)。
// 写しは DO と同じ取り込みで戻すので、d1_migrations は無く、器のテーブル(_kakeibo_*)がある
// 移行を足すたびに、その移行の前後のテーブルの名前で書き直す(今は 0023 = 商品に負担の 2 列を足し、特別費・へそくりからの商品カテゴリの商品の負担をその値にし、
// その商品カテゴリを変動費に・へそくりからの商品カテゴリをやめたものにし、商品カテゴリの種類に自費を足し、振込の記録に自費の上乗せの和の列を足す = データと照合 表 BD・表 TX。2026-12-18 利用者の回答「移す」)
import type { DatabaseSync } from 'node:sqlite'
import type { Check, CheckList } from './migrate-compare'

/** この一覧が一緒に確かめる続きの移行(写しが当て済みか、後に一覧に無い移行が残れば、比べるスクリプトは比べずに止まる = 次の移行のときに一覧を書き直す) */
export const MIGRATIONS = ['0023_item_burdens']

/** 列を足すテーブルと、足す列 */
const ITEMS = 'items'
const PAYMENTS = 'contribution_payments'
const RECURRING = 'recurring_entries'
const ADDED: Record<string, readonly string[]> = { [ITEMS]: ['burden', 'burden_user_id'], [PAYMENTS]: ['personal_total'], [RECURRING]: ['burden', 'burden_user_id'] }
/** 値を書き換えるテーブルと、書き換える列 */
const CATEGORIES = 'item_categories'
const REWRITTEN_COLUMNS = ['kind', 'retired_at']
/** 行を足すテーブル */
const KINDS = 'item_category_kinds'
/** 負担へ移す種類(前の商品カテゴリの種類 = 後の商品の負担) */
const MOVED_KINDS = ['extra', 'savings']
/** やめたものにする種類(へそくりからの商品カテゴリは選べなくする。特別費は名前で残る商品カテゴリ(旅行など)なので変動費のまま使う) */
const RETIRED_KINDS = ['savings']
/** 触らないテーブルから外す物(器のテーブルは internal で外す) */
const CHANGED: readonly string[] = [...Object.keys(ADDED), CATEGORIES, KINDS]

/** SQL の IN (…) に書く名前の並び(名前はこのファイルの定数だけ) */
const sqlList = (names: readonly string[]) => names.map((n) => `'${n}'`).join(', ')
const rows = (db: DatabaseSync, sql: string, ...params: string[]) => db.prepare(sql).all(...params)
const tables = (db: DatabaseSync, exclude: readonly string[]) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name")
    .map((r) => String(r.name))
    .filter((n) => !exclude.includes(n))
const columnsOf = (db: DatabaseSync, table: string, except: readonly string[]) =>
  rows(db, `SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)
    .map((r) => String(r.name))
    .filter((n) => !except.includes(n))

/** 触らないテーブルの全部の行(テーブルの名前を頭に付ける。番号の続き sqlite_sequence も含める) */
const untouched = (internal: readonly string[]) => (db: DatabaseSync) => [
  ...tables(db, [...internal, ...CHANGED]).flatMap((t) => rows(db, `SELECT * FROM ${t}`).map((r) => ({ t, ...r }))),
  ...(rows(db, "SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0 ? rows(db, 'SELECT * FROM sqlite_sequence').map((r) => ({ t: 'sqlite_sequence', ...r })) : []),
]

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

/** テーブルの形(列の型・NOT NULL・既定・主キー・外部キー・索引・CHECK・STRICT・AUTOINCREMENT)を行の並びにする。足す列とそれに触れる外部キー・CHECK・索引は除く */
const shapeOf = (table: string, added: readonly string[]) => (db: DatabaseSync) => {
  const sql = normalize(String(rows(db, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table)[0]?.sql ?? ''))
  return [
    ...rows(db, `SELECT cid, name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo('${table}') ORDER BY cid`)
      .filter((c) => !added.includes(String(c.name)))
      .map((c, at) => ({ part: 'column', at, name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk, hidden: c.hidden })),
    ...rows(db, `SELECT "table", "from", "to", on_update, on_delete, "match" FROM pragma_foreign_key_list('${table}')`)
      .filter((f) => !added.includes(String(f.from)))
      .map((f) => ({ part: 'fk', ...f })),
    ...rows(db, "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL", table)
      .filter((i) => !mentions(String(i.sql), added))
      .map((i) => ({ part: 'index', name: i.name, sql: normalize(String(i.sql)) })),
    ...checksOf(sql)
      .filter((c) => !mentions(c, added))
      .map((c) => ({ part: 'check', sql: c })),
    { part: 'flags', strict: sql.endsWith('STRICT'), autoincrement: sql.includes('AUTOINCREMENT') },
  ]
}

/** テーブル・索引・トリガーの定義(器のテーブルと、列を足すテーブルの定義の文を除く。足すテーブルの索引・トリガーは比べる = 移行が落としていない) */
const definitions = (internal: readonly string[]) => (db: DatabaseSync) =>
  rows(
    db,
    `SELECT type, name, tbl_name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_'
       AND NOT (type = 'table' AND name IN (${sqlList(internal)}))
       AND NOT (type = 'table' AND name IN (${sqlList(Object.keys(ADDED))}))`,
  )

/** 確かめの一覧(internal = 器のテーブルの名前。scripts/lib/local-store.ts の INTERNAL_TABLES) */
export const checks = (internal: readonly string[]): Check[] => [
  { name: '触らないテーブル(全部の行と番号の続き)', query: untouched(internal) },
  // 前からある列は前後で同じ(足す列は後の確かめ = EXTRA)
  ...Object.entries(ADDED).flatMap(([table, added]): Check[] => [
    { name: `${table}(前からある列)`, query: (db) => rows(db, `SELECT ${columnsOf(db, table, added).join(', ')} FROM ${table}`) },
    { name: `${table} の定義`, query: shapeOf(table, added) },
  ]),
  // 書き換える 2 列のほかは前後で同じ
  { name: `${CATEGORIES}(書き換えない列)`, query: (db) => rows(db, `SELECT ${columnsOf(db, CATEGORIES, REWRITTEN_COLUMNS).join(', ')} FROM ${CATEGORIES}`) },
  // 足すテーブルの定義のほかは同じ
  { name: '定義', query: definitions(internal) },
]

/** 違えば problems、同じなら lines に足す */
const expectSame = (out: { problems: string[]; lines: string[] }, label: string, got: string | number, want: string | number) => {
  if (got !== want) out.problems.push(`${label}: ${got}(期待 ${want})`)
  else out.lines.push(`${label}\t${got}`)
}

type Remembered = {
  /** 商品の id → 後の負担(前の商品カテゴリの種類が移す種類ならその値、ほかは家計費) */
  burdens: Map<string, string>
  /** 商品カテゴリの id → 後の種類と、やめたものか */
  categories: Map<string, { kind: string; retired: boolean; retiredAt: unknown }>
  kinds: string[]
  /** 固定費入力の id → 後の負担(商品と同じく前の商品カテゴリの種類から) */
  recurring: Map<string, string>
}

/** 移行ごとの確かめ: 前の写しから覚える値(before)と、後の写しで確かめて誤りの文を返す(after) */
export const EXTRA: CheckList<Remembered>['EXTRA'] = {
  before: (db) => ({
    burdens: new Map(
      rows(db, `SELECT i.id, k.kind FROM ${ITEMS} i JOIN ${CATEGORIES} k ON k.id = i.category_id`).map((r) => [String(r.id), MOVED_KINDS.includes(String(r.kind)) ? String(r.kind) : 'household']),
    ),
    categories: new Map(
      rows(
        db,
        `SELECT id, kind, retired_at, EXISTS (SELECT 1 FROM recurring_entries r WHERE r.category_id = k.id AND r.ended_at IS NULL) AS recurring FROM ${CATEGORIES} k`,
      ).map((r) => {
        const kind = String(r.kind)
        // 続いている固定費入力が使う商品カテゴリはやめない(移行の守り)
        const retire = RETIRED_KINDS.includes(kind) && r.retired_at === null && r.recurring === 0
        return [String(r.id), { kind: MOVED_KINDS.includes(kind) ? 'variable' : kind, retired: r.retired_at !== null || retire, retiredAt: retire ? undefined : r.retired_at }]
      }),
    ),
    kinds: rows(db, `SELECT code FROM ${KINDS} ORDER BY code`).map((r) => String(r.code)),
    recurring: new Map(
      rows(db, `SELECT r.id, k.kind FROM ${RECURRING} r LEFT JOIN ${CATEGORIES} k ON k.id = r.category_id`).map((r) => [String(r.id), MOVED_KINDS.includes(String(r.kind)) ? String(r.kind) : 'household']),
    ),
  }),
  after: (db, remembered) => {
    const out = { problems: [] as string[], lines: [] as string[] }
    const recurring = rows(db, `SELECT id, burden FROM ${RECURRING}`)
    expectSame(out, '負担が前の商品カテゴリの種類と違う固定費入力', recurring.filter((r) => remembered.recurring.get(String(r.id)) !== r.burden).length, 0)
    for (const b of MOVED_KINDS) out.lines.push(`負担 ${b} の固定費入力\t${recurring.filter((r) => r.burden === b).length}`)
    const items = rows(db, `SELECT id, burden, burden_user_id FROM ${ITEMS}`)
    const wrongBurden = items.filter((r) => remembered.burdens.get(String(r.id)) !== r.burden || r.burden_user_id !== null)
    expectSame(out, '負担が前の商品カテゴリの種類と違う商品', wrongBurden.length, 0)
    for (const b of ['household', ...MOVED_KINDS]) out.lines.push(`負担 ${b} の商品\t${items.filter((r) => r.burden === b).length}`)
    const cats = rows(db, `SELECT id, kind, retired_at FROM ${CATEGORIES}`)
    const wrongCategory = cats.filter((r) => {
      const want = remembered.categories.get(String(r.id))
      return !want || want.kind !== r.kind || want.retired !== (r.retired_at !== null) || (want.retiredAt !== undefined && want.retiredAt !== r.retired_at)
    })
    expectSame(out, '種類・やめた時刻が期待と違う商品カテゴリ', wrongCategory.length + Math.abs(cats.length - remembered.categories.size), 0)
    expectSame(out, `移した種類の商品カテゴリ`, cats.filter((r) => MOVED_KINDS.includes(String(r.kind))).length, 0)
    expectSame(out, `${PAYMENTS} の自費の和が 0 でない記録`, Number(rows(db, `SELECT COUNT(*) AS n FROM ${PAYMENTS} WHERE personal_total <> 0`)[0]?.n), 0)
    expectSame(out, `${KINDS} の行`, rows(db, `SELECT code FROM ${KINDS} ORDER BY code`).map((r) => String(r.code)).join(','), [...remembered.kinds, 'personal'].sort().join(','))
    return out
  },
}
