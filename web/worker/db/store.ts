// 世帯の DO の SQLite の器(基盤 §9.4・表 IM・§9.5 の書き出しの形)。版の表・移行の当て方・書き出し・取り込み。
// どれも tx の callback の中で呼ぶ(ハンドルは run.ts の tx が渡す = R1)
import { z } from 'zod'
import type { MigrationFile } from './migration-files'
import type { SqlValue, TxDb } from './run'

const CREATE_INTERNAL = `
CREATE TABLE IF NOT EXISTS _kakeibo_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS _kakeibo_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS _kakeibo_ops (file TEXT PRIMARY KEY, kind TEXT NOT NULL, ok INTEGER NOT NULL CHECK (ok IN (0, 1)), error TEXT, result TEXT NOT NULL, ran_at TEXT NOT NULL) STRICT;`

/** DO の生まれ(表 IM の取り込みファイルの頭)。書き出しの頭はいつも export(§9.5) */
export const SOURCES = ['d1_copy', 'export', 'blank'] as const
export type Source = (typeof SOURCES)[number]

/** 器の表(ちょうどこの 3 つ。ほかの `_kakeibo_` の名前は家族の記録と同じに書き出す = 隠れた状態を作らない。表 OW) */
export const INTERNAL_TABLES = ['_kakeibo_migrations', '_kakeibo_meta', '_kakeibo_ops'] as const
/**
 * 書き出しに入れない物(DO の内部・SQLite の内部の名前の頭と、器の 3 つの表そのもの。器の表の上のトリガーなど、ほかの物は書き出す = 表 OW)。
 * `__miniflare_` = 手元の開発サーバー(miniflare)が名前で取った DO に作る表(`__miniflare_do_name`。本番には無い。数えると手元の DO が「まっさらでない」になり、取り込みファイルを読まない)
 */
const isExcluded = (o: { type: string; name: string }) =>
  o.name.startsWith('_cf_') ||
  o.name.startsWith('__miniflare_') ||
  o.name.startsWith('sqlite_') ||
  (o.type === 'table' && (INTERNAL_TABLES as readonly string[]).includes(o.name))

/** 文の中の文字の値・名前の引用・注釈を除く(AUTOINCREMENT の語を、表の定義の語としてだけ見る) */
const withoutLiterals = (sql: string) => sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, ' ')

/** 取り込みが受ける値 = 書き出しが出しうる値だけ(文字・安全な整数・null。exportable と同じ規則。受けたのに書き出せない DO を作らない) */
const safeInt = z.number().refine(Number.isSafeInteger)
const sqlValue = z.union([z.string(), safeInt, z.null()])
/** 書き出し・取り込みファイルの形(§9.5)。表 IM の IM3 は、この形に合わないファイルを断る */
export const snapshotSchema = z
  .strictObject({
  head: z.strictObject({
    format: z.literal(1),
    householdKey: z.string().min(1),
    migrations: z.array(z.string()),
    sqliteSequence: z.array(z.tuple([z.string(), safeInt])),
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
    for (const o of snap.schema) if (isExcluded(o)) ctx.addIssue({ code: 'custom', message: `除く表: ${o.name}` })
    for (const t of snap.tables) {
      if (!tables.has(t.name)) ctx.addIssue({ code: 'custom', message: `schema に無い表: ${t.name}` })
      if (t.rows.some((r) => r.length !== t.columns.length)) ctx.addIssue({ code: 'custom', message: `列の数と合わない行: ${t.name}` })
    }
    // 出どころ blank は頭だけ(表 IM。api が流せるのは一覧の名前か blank の DO だけ = 表 OW の OW7 なので、写しを blank と名乗らせない)
    if (snap.head.source === 'blank' && (snap.head.migrations.length > 0 || snap.head.sqliteSequence.length > 0 || snap.schema.length > 0 || snap.tables.length > 0))
      ctx.addIssue({ code: 'custom', message: 'blank は頭だけ' })
    // sqlite_sequence は書き出しが出しうる形だけ: 名前は重ならず、schema の AUTOINCREMENT の表だけを指す(SQLite がほかの表に行を作らない)
    const autoincrement = new Set(snap.schema.filter((o) => o.type === 'table' && /\bAUTOINCREMENT\b/i.test(withoutLiterals(o.sql))).map((o) => o.name))
    const seen = new Set<string>()
    for (const [name] of snap.head.sqliteSequence) {
      if (!autoincrement.has(name)) ctx.addIssue({ code: 'custom', message: `AUTOINCREMENT の表でない sqlite_sequence: ${name}` })
      if (seen.has(name)) ctx.addIssue({ code: 'custom', message: `重なる sqlite_sequence: ${name}` })
      seen.add(name)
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
  recordMigration(db, m.name, now)
  checkForeignKeys(db)
}

/** 版の表に、当てた(か取り込んだ写しが当てていた)移行の名前を入れる */
export function recordMigration(db: TxDb, name: string, now: string) {
  db.query('INSERT INTO _kakeibo_migrations (name, applied_at) VALUES (?, ?)', name, now)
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
    .filter((o) => !isExcluded(o))
    .sort((a, b) => order[a.type] - order[b.type] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** 書き出しに入る値(文字・安全な整数・null)だけを通す。BLOB(ArrayBuffer)・無限大・大きな整数は JSON で形が変わるので投げる */
function exportable(table: string, value: unknown): string | number | null {
  // 表に REAL の列は無いので、数は安全な整数だけ(2^53 を超えると JSON で丸まり、取り込んだ値が元と違う)
  if (value === null || typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) return value
  throw new Error(`unexportable_value: ${table}`)
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/** 書き出しの中身(頭の指紋・時刻・コードの版は呼び手が足す)。表ごとの行は rowid の順(WITHOUT ROWID の表は無い) */
export function readSnapshot(db: TxDb): Omit<Snapshot, 'head'> & { migrations: string[]; sqliteSequence: [string, number][] } {
  const schema = userObjects(db)
  const tables = schema
    .filter((o) => o.type === 'table')
    .map((t) => {
      const columns = db.query(`SELECT name FROM pragma_table_info(?) ORDER BY cid`, t.name).map((r) => String(r.name))
      const rows = db.query(`SELECT * FROM ${quote(t.name)} ORDER BY rowid`).map((r) => columns.map((c) => exportable(t.name, r[c] ?? null)))
      return { name: t.name, columns, rows }
    })
  const hasSequence = db.query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0
  const sqliteSequence: [string, number][] = hasSequence
    ? db.query('SELECT name, seq FROM sqlite_sequence ORDER BY name').map((r) => {
        const name = exportable('sqlite_sequence', r.name)
        const seq = exportable('sqlite_sequence', r.seq)
        if (typeof name !== 'string' || typeof seq !== 'number') throw new Error('unexportable_value: sqlite_sequence')
        return [name, seq]
      })
    : []
  return { schema, tables, migrations: appliedMigrations(db), sqliteSequence }
}

/** 指紋の元 = 書き出しの中身(表の定義・行・移行の一覧・sqlite_sequence)。頭の出どころ・時刻・コードの版は入れない(同じ中身なら同じ指紋) */
export type SnapshotBody = Pick<Snapshot, 'schema' | 'tables'> & Pick<SnapshotHead, 'migrations' | 'sqliteSequence'>

/** 取り込みファイル・書き出しのファイルの中身(頭の指紋と比べる) */
export const bodyOf = (snap: Snapshot): SnapshotBody => ({ schema: snap.schema, tables: snap.tables, migrations: snap.head.migrations, sqliteSequence: snap.head.sqliteSequence })

/** 指紋(§9.5): 中身の JSON の sha256。DO の書き出しと手元の写し(scripts/lib/local-store.ts)が同じこの関数で作る */
export async function fingerprintOf(body: SnapshotBody): Promise<string> {
  const text = JSON.stringify({ schema: body.schema, tables: body.tables, migrations: body.migrations, sqliteSequence: body.sqliteSequence })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 表 IM の IM4: まっさらな DO に取り込みファイルを入れ、残りの移行を当てる(1 つの tx の中で呼ぶ)。
 * 順(§9 の表 IM の IM4): defer_foreign_keys → 表 → 行 → sqlite_sequence(行が入れた値以上を確かめて頭の値に置き換える)→ 版の行と出どころ
 * → 索引・トリガー・VIEW → 作った物の名前と文がファイルの schema と同じ → 読み戻した行と sqlite_sequence がファイルと同じ → 残りの移行
 * → foreign_key_check
 */
export function importSnapshot(db: TxDb, snap: Snapshot, remaining: readonly MigrationFile[], now: string) {
  db.query('PRAGMA defer_foreign_keys = ON')
  ensureInternal(db)
  for (const o of snap.schema) if (o.type === 'table') db.query(o.sql)
  for (const t of snap.tables) {
    const sql = `INSERT INTO ${quote(t.name)} (${t.columns.map(quote).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`
    for (const row of t.rows) db.query(sql, ...(row as SqlValue[]))
  }
  // 行を入れると SQLite が seq を自動で入れる(= 表の行の最大の rowid)。頭の値はそれ以上でなければならない(足りないと、消した id を
  // 使い直す = 移行 0010 が止めていること)。足りなければ形が違うファイルとして断り、合えば頭の値に置き換える(この時点の行はファイルの表だけ)
  const hasSequence = db.query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length > 0
  if (!hasSequence && snap.head.sqliteSequence.length > 0) throw new Error('import_sequence_mismatch')
  if (hasSequence) {
    const head = new Map(snap.head.sqliteSequence)
    for (const r of db.query('SELECT name, seq FROM sqlite_sequence')) {
      const want = head.get(String(r.name))
      if (want === undefined || want < Number(r.seq)) throw new Error('import_sequence_mismatch')
    }
    db.query('DELETE FROM sqlite_sequence')
    for (const [name, seq] of snap.head.sqliteSequence) db.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', name, seq)
  }
  // 器の表は、ファイルの索引・トリガーを作る前に書く(器の表の上のトリガーが取り込みで動かない = 書き出しのとおりに戻る)
  for (const name of snap.head.migrations) recordMigration(db, name, now)
  setMeta(db, 'source', snap.head.source)
  setMeta(db, AFTER_IMPORT, now)
  for (const o of snap.schema) if (o.type !== 'table') db.query(o.sql)
  // ファイルの文が、名札(type・name)のとおりの物だけを作ったこと(複数の文を書いた sql・取り違えた文を断る)
  const sig = (o: { type: string; name: string; sql: string }) => `${o.type} ${o.name} ${o.sql}`
  const made = userObjects(db).map(sig).sort()
  const declared = snap.schema.map(sig).sort()
  if (JSON.stringify(made) !== JSON.stringify(declared)) throw new Error('import_schema_mismatch')
  // 入れた行と sqlite_sequence を書き出しと同じ読み方で読み戻し、ファイルとちょうど同じこと(取り込みが受けるのは書き出しが出しうる形だけ:
  // 同じ表が 2 つ・表が欠ける・列の並びが違う・型が変わる値・振られた id を、1 つの照らしで断る)
  // 読み戻しが投げた(型が変わって書き出しに出せない値・rowid の無い表)も、読み戻しがファイルと合わないことにする(理由の名前を 1 つに)
  let back: ReturnType<typeof readSnapshot>
  try {
    back = readSnapshot(db)
  } catch {
    throw new Error('import_rows_mismatch')
  }
  const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  const tablesJson = (ts: readonly { name: string }[]) => JSON.stringify([...ts].sort((a, b) => byText(a.name, b.name)))
  const sequenceJson = (xs: readonly (readonly [string, number])[]) => JSON.stringify([...xs].sort((a, b) => byText(a[0], b[0])))
  if (tablesJson(back.tables) !== tablesJson(snap.tables) || sequenceJson(back.sqliteSequence) !== sequenceJson(snap.head.sqliteSequence))
    throw new Error('import_rows_mismatch')
  // 残りの移行はふだんの起動と同じに当てる(器の表の上のトリガーも、ふだんの移行と同じに動く)
  for (const m of remaining) {
    db.query(m.sql)
    recordMigration(db, m.name, now)
  }
  checkForeignKeys(db)
}

export type OpRecord = { kind: string; ok: boolean; error: string | null; result: Record<string, unknown>; ranAt: string }

/** 運用の操作の記録(表 OW の正本。ファイルの名前ごと。流していなければ null) */
export function opRecord(db: TxDb, file: string): OpRecord | null {
  const [row] = db.query('SELECT kind, ok, error, result, ran_at FROM _kakeibo_ops WHERE file = ?', file)
  if (!row) return null
  return { kind: String(row.kind), ok: row.ok === 1, error: row.error === null ? null : String(row.error), result: JSON.parse(String(row.result)) as Record<string, unknown>, ranAt: String(row.ran_at) }
}

/** 記録の結果を置き換える(api の要求ごとの途中経過と流し終わり = 表 OW の OW9) */
export function completeOp(db: TxDb, file: string, ok: boolean, result: Record<string, unknown>) {
  db.query('UPDATE _kakeibo_ops SET ok = ?, result = ? WHERE file = ?', ok ? 1 : 0, JSON.stringify(result), file)
}

/**
 * 運用の操作を流したことを残す(同じファイルは 2 回流さない = 主キー。既にあれば何もしない = 回が重なったら先の記録を残す)。
 * ok・error は api の失敗のため(export はいつも ok)
 */
export function recordOp(db: TxDb, file: string, op: Omit<OpRecord, 'ranAt'>, now: string) {
  db.query(
    'INSERT INTO _kakeibo_ops (file, kind, ok, error, result, ran_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (file) DO NOTHING',
    file,
    op.kind,
    op.ok ? 1 : 0,
    op.error,
    JSON.stringify(op.result),
    now,
  )
}
