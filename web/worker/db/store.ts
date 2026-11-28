// 世帯の DO の SQLite の器(基盤 §9.4・表 IM・§9.5 の書き出しの形)。版の表・移行の当て方・書き出し・取り込み。
// どれも tx の callback の中で呼ぶ(ハンドルは run.ts の tx が渡す = R1)
import { z } from 'zod'
import type { MigrationFile } from './migration-files'
import type { SqlValue, TxDb } from './run'

/** 器の表(書き出しに入れない。名前の頭 `_kakeibo_` で分ける) */
const INTERNAL_PREFIX = '_kakeibo_'
const CREATE_INTERNAL = `
CREATE TABLE IF NOT EXISTS _kakeibo_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS _kakeibo_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`

/** DO の生まれ(表 IM の取り込みファイルの頭)。書き出しの頭はいつも export(§9.5) */
export const SOURCES = ['d1_copy', 'export', 'blank'] as const
export type Source = (typeof SOURCES)[number]

/** 書き出しに入れない名前の頭(DO の内部・SQLite の内部・器の表) */
const EXCLUDED = ['_cf_', 'sqlite_', INTERNAL_PREFIX]

const sqlValue = z.union([z.string(), z.number(), z.null()])
/** 書き出し・取り込みファイルの形(§9.5)。表 IM の IM3 は、この形に合わないファイルを断る */
export const snapshotSchema = z
  .strictObject({
  head: z.strictObject({
    format: z.literal(1),
    householdKey: z.string().min(1),
    migrations: z.array(z.string()),
    sqliteSequence: z.array(z.tuple([z.string(), z.number().int()])),
    source: z.enum(SOURCES),
    codeVersion: z.string(),
    exportedAt: z.string(),
    fingerprint: z.string(),
  }),
  schema: z.array(z.strictObject({ type: z.enum(['table', 'index', 'trigger', 'view']), name: z.string(), sql: z.string() })),
  tables: z.array(z.strictObject({ name: z.string(), columns: z.array(z.string()), rows: z.array(z.array(sqlValue)) })),
})
  // 行の値の数 = 列の数・行を持つ表は schema の表・器の表と内部の表を持たない(表 IM の IM3。器の表の値をファイルが書き換えない)
  .superRefine((snap, ctx) => {
    const tables = new Set(snap.schema.filter((o) => o.type === 'table').map((o) => o.name))
    for (const o of snap.schema) if (EXCLUDED.some((p) => o.name.startsWith(p))) ctx.addIssue({ code: 'custom', message: `除く表: ${o.name}` })
    for (const t of snap.tables) {
      if (!tables.has(t.name)) ctx.addIssue({ code: 'custom', message: `schema に無い表: ${t.name}` })
      if (t.rows.some((r) => r.length !== t.columns.length)) ctx.addIssue({ code: 'custom', message: `列の数と合わない行: ${t.name}` })
    }
  })

export type Snapshot = z.infer<typeof snapshotSchema>
export type SnapshotHead = Snapshot['head']

/** 器の表を作る(無ければ)。表がある DO が起きるたびと、取り込みの tx の初めに流す(まっさらで断る起動 = IM2・IM3 は何も作らない) */
export function ensureInternal(db: TxDb) {
  db.query(CREATE_INTERNAL)
}

/** 器の表があるか(まっさらな DO には無い) */
function hasInternal(db: TxDb): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_kakeibo_migrations'").length > 0
}

/** 家族の記録の表が 1 つも無い(まっさら)か */
export function isBlank(db: TxDb): boolean {
  return userObjects(db).length === 0
}

/** 当てた移行の名前(当てた順)。器の表が無ければ空 */
export function appliedMigrations(db: TxDb): string[] {
  if (!hasInternal(db)) return []
  return db.query('SELECT name FROM _kakeibo_migrations ORDER BY name').map((r) => String(r.name))
}

/** 取り込みの後の書き出しと、取り込みファイルをどけるのが済んでいない(取り込みと同じ tx で付け、済んだら外す) */
export const AFTER_IMPORT = 'after_import'

export function afterImportPending(db: TxDb): boolean {
  return hasInternal(db) && metaValue(db, AFTER_IMPORT) !== null
}

export function clearAfterImport(db: TxDb) {
  db.query('DELETE FROM _kakeibo_meta WHERE key = ?', AFTER_IMPORT)
}

/** 移行を 1 つ当てて版の行を入れる。外部キーの違反が残れば投げる(R4。tx ごと戻る) */
export function applyMigration(db: TxDb, m: MigrationFile, now: string) {
  db.query(m.sql)
  db.query('INSERT INTO _kakeibo_migrations (name, applied_at) VALUES (?, ?)', m.name, now)
  checkForeignKeys(db)
}

/** 外部キーの違反が 1 行でもあれば投げる(R4: 残ったまま確定すると DO が黙って前の状態へ戻されるため) */
export function checkForeignKeys(db: TxDb) {
  const bad = db.query('PRAGMA foreign_key_check')
  if (bad.length > 0) throw new Error(`foreign_key_check: ${bad.length} 行(先頭 ${JSON.stringify(bad[0])})`)
}

export function metaValue(db: TxDb, key: string): string | null {
  const [row] = db.query('SELECT value FROM _kakeibo_meta WHERE key = ?', key)
  return row ? String(row.value) : null
}

function setMeta(db: TxDb, key: string, value: string) {
  db.query('INSERT INTO _kakeibo_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
}

/** 書き出しに入れる表・索引・トリガー(自動の索引は sql が無いので入らない)。表を先に、名前の順 */
function userObjects(db: TxDb) {
  const order = { table: 0, view: 1, index: 2, trigger: 3 } as const
  return db
    .query('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL')
    .map((r) => ({ type: String(r.type) as keyof typeof order, name: String(r.name), sql: String(r.sql) }))
    .filter((o) => !EXCLUDED.some((p) => o.name.startsWith(p)))
    .sort((a, b) => order[a.type] - order[b.type] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/** 書き出しの中身(頭の指紋・時刻・コードの版は呼び手が足す)。表ごとの行は rowid の順(WITHOUT ROWID の表は無い) */
export function readSnapshot(db: TxDb): Omit<Snapshot, 'head'> & { migrations: string[]; sqliteSequence: [string, number][] } {
  const schema = userObjects(db)
  const tables = schema
    .filter((o) => o.type === 'table')
    .map((t) => {
      const columns = db.query(`SELECT name FROM pragma_table_info(?) ORDER BY cid`, t.name).map((r) => String(r.name))
      const rows = db.query(`SELECT * FROM ${quote(t.name)} ORDER BY rowid`).map((r) => columns.map((c) => r[c] ?? null))
      return { name: t.name, columns, rows }
    })
  const hasSequence = db.query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0
  const sqliteSequence: [string, number][] = hasSequence
    ? db.query('SELECT name, seq FROM sqlite_sequence ORDER BY name').map((r) => [String(r.name), Number(r.seq)])
    : []
  return { schema, tables, migrations: appliedMigrations(db), sqliteSequence }
}

/**
 * 表 IM の IM4: まっさらな DO に取り込みファイルを入れ、残りの移行を当てる(1 つの tx の中で呼ぶ)。
 * 順(§9 の表 IM): defer_foreign_keys → 表 → 行 → sqlite_sequence → 索引・トリガー → 版の行 → 残りの移行 → foreign_key_check
 */
export function importSnapshot(db: TxDb, snap: Snapshot, remaining: readonly MigrationFile[], now: string) {
  db.query('PRAGMA defer_foreign_keys = ON')
  ensureInternal(db)
  for (const o of snap.schema) if (o.type === 'table') db.query(o.sql)
  for (const t of snap.tables) {
    const sql = `INSERT INTO ${quote(t.name)} (${t.columns.map(quote).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`
    for (const row of t.rows) db.query(sql, ...(row as SqlValue[]))
  }
  if (snap.head.sqliteSequence.length > 0) {
    db.query('DELETE FROM sqlite_sequence')
    for (const [name, seq] of snap.head.sqliteSequence) db.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', name, seq)
  }
  for (const o of snap.schema) if (o.type !== 'table') db.query(o.sql)
  for (const name of snap.head.migrations) db.query('INSERT INTO _kakeibo_migrations (name, applied_at) VALUES (?, ?)', name, now)
  setMeta(db, 'source', snap.head.source)
  setMeta(db, AFTER_IMPORT, now)
  for (const m of remaining) {
    db.query(m.sql)
    db.query('INSERT INTO _kakeibo_migrations (name, applied_at) VALUES (?, ?)', m.name, now)
  }
  checkForeignKeys(db)
}
