// 手元の写し(基盤 §9.5 の「手元の写し」)。世帯の DO と同じ器の関数(worker/db/store.ts)を、手元の SQLite(node:sqlite)の上で使う:
// D1 の写しを取り込みファイル(source = d1_copy)に直す・取り込みファイルや書き出しを手元の SQLite に戻す・残りの移行を当てる・戻せる順の .sql を作る。
// 使うのは backup(scripts/backup-d1.mjs)・check:migrate(scripts/migrate.check.mjs)・check:rows(scripts/rows.check.ts)。
// .mjs からは Vite の runnerImport で読む(Worker のファイルの読み込みと import.meta.glob をそのまま通すため)
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { CONTRACT_VERSION } from '../../shared/contract-version'
import { MIGRATIONS, type MigrationFile } from '../../worker/db/migration-files'
import { checkBind, isThenable, type SqlRow, type SqlValue, type TxDb } from '../../worker/db/run'
import { applyMigration, bodyOf, ensureInternal, fingerprintOf, importSnapshot, readSnapshot, recordMigration, snapshotSchema, type Snapshot } from '../../worker/db/store'
import { importRefusal, migrationPlan, type HouseholdKey } from '../../worker/domain/store'
import { closeReporting } from './steps'

export { closeReporting } from './steps'

export { INTERNAL_TABLES } from '../../worker/db/store'
export { parseStoreName } from '../../worker/domain/store'

/** 毎日の書き出しが止まったことに気づく幅(§9.5: latest.json の時刻がこれより古いか、FUTURE_SKEW_MS より先なら写しを失敗にする) */
export const STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000
/** 時計のずれとして受ける先の時刻の幅 */
export const FUTURE_SKEW_MS = 5 * 60 * 1000
/** コードが持つ移行の名前(DO の起動と同じ一覧) */
const MIGRATION_NAMES = MIGRATIONS.map((m) => m.name)

/** 注釈・空白・; を除いた文字(空なら文が無い) */
const withoutComments = (sql: string) => sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|[\s;]/g, '')

/**
 * 1 つのトランザクションで器の関数を流す(DO の tx = worker/db/run.ts と同じ約束: 投げたら全部戻す・callback は同期 = Promise を返せば断る(R1)・
 * ハンドルは callback の外で使えない(R1)・束ねられるのは文字・有限の数・null だけ(R5)・複数の文は束ねる値を持てず、全部の文を流して行を返さない = TxDb の約束)
 */
export function inTx<T>(sqlite: DatabaseSync, fn: (db: TxDb) => T extends PromiseLike<unknown> ? never : T): T {
  let open = true
  const guard = () => {
    if (!open) throw new Error('inTx: ハンドルを callback の外で使った')
  }
  const db: TxDb = {
    query(sql: string, ...binds: SqlValue[]): SqlRow[] {
      guard()
      binds.forEach(checkBind)
      if (withoutComments(sql) === '') return [] // 注釈だけの文は何もしない(node:sqlite は文を作らない)
      const stmt = sqlite.prepare(sql)
      // prepare は最初の文だけを作る。後ろに文が残る(移行のファイル・器の表を作る文)なら、DO の exec と同じに全部を流す
      if (withoutComments(sql.slice(sql.indexOf(stmt.sourceSQL) + stmt.sourceSQL.length)) !== '') {
        if (binds.length > 0) throw new Error('inTx: 複数の文は束ねる値を持てない')
        sqlite.exec(sql)
        return []
      }
      if (stmt.columns().length === 0) {
        stmt.run(...binds)
        return []
      }
      return stmt.all(...binds) as SqlRow[]
    },
    changes() {
      guard()
      return Number((sqlite.prepare('SELECT changes() AS n').get() as { n: number }).n)
    },
    lastRowId() {
      guard()
      return Number((sqlite.prepare('SELECT last_insert_rowid() AS n').get() as { n: number }).n)
    },
  }
  sqlite.exec('BEGIN')
  try {
    const out = fn(db)
    if (isThenable(out)) throw new Error('inTx: callback が Promise を返した(同期で書く)')
    sqlite.exec('COMMIT')
    return out
  } catch (e) {
    if (sqlite.isTransaction) sqlite.exec('ROLLBACK') // SQLite が自分で戻した後は流さない(元の誤りを隠さない)
    throw e
  } finally {
    open = false
  }
}

/**
 * D1 の写し(`wrangler d1 export` の .sql か、それを戻せる順に並べた .sql)を取り込みファイル(source = d1_copy)に直す(§9.5)。
 * `d1_migrations` の表は頭の移行の一覧(拡張子を除いた名前)に読み替え、表そのものと `_cf_` の物は外す。表の定義は D1 の `sqlite_master.sql` のまま
 * (写しを SQLite に流すと `IF NOT EXISTS` を除いた元の文が `sqlite_master` に入る)。表・行の読み方は DO の書き出しと同じ関数(readSnapshot)
 */
export async function d1CopySnapshot(sql: string, householdKey: string, exportedAt: string): Promise<Snapshot> {
  // 写しは表を作った順に行を入れるので、外部キーの検査を切って中身だけを入れる(並びの問題は戻せる順の .sql と同じ)
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false })
  try {
    sqlite.exec(sql)
    const body = inTx(sqlite, (db) => {
      const has = (name: string) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).length > 0
      // D1 の写しには移行の記録がいつもある(無ければ D1 の写しでない = 戻せる順の do_*.sql などを移行の前と読み違えない)
      if (!has('d1_migrations')) throw new Error('not_d1_copy: d1_migrations の表が無い(D1 の写しでない。DO の写しは .json を渡す)')
      const migrations = db.query('SELECT name FROM d1_migrations ORDER BY id').map((r) => String(r.name).replace(/\.sql$/, ''))
      db.query('DROP TABLE d1_migrations')
      if (has('sqlite_sequence')) db.query("DELETE FROM sqlite_sequence WHERE name = 'd1_migrations' OR substr(name, 1, 4) = '_cf_'")
      ensureInternal(db)
      for (const name of migrations) recordMigration(db, name, exportedAt)
      return readSnapshot(db)
    })
    const snap: Snapshot = {
      head: {
        format: 1,
        householdKey,
        migrations: body.migrations,
        sqliteSequence: body.sqliteSequence,
        source: 'd1_copy',
        codeVersion: CONTRACT_VERSION,
        exportedAt,
        fingerprint: await fingerprintOf(body),
      },
      schema: body.schema,
      tables: body.tables,
    }
    return snapshotSchema.parse(snap)
  } finally {
    closeReporting(sqlite, 'D1 の写しを読む SQLite')
  }
}

/** 書き出し・取り込みファイルの JSON を読み、形(表 IM の IM3 と同じ schema)と、頭の指紋が中身と合うことを確かめる */
export async function parseSnapshotFile(text: string): Promise<Snapshot> {
  const snap = snapshotSchema.parse(JSON.parse(text))
  if ((await fingerprintOf(bodyOf(snap))) !== snap.head.fingerprint) throw new Error('fingerprint_mismatch: 頭の指紋がファイルの中身と合わない')
  return snap
}

/** 取り込みファイル・書き出しを、DO と同じ取り込み(importSnapshot。移行は当てない)で新しい手元の SQLite に戻し、読み戻した中身が同じ指紋になることを確かめる */
export async function openSnapshot(snap: Snapshot, now: string): Promise<DatabaseSync> {
  const sqlite = new DatabaseSync(':memory:')
  try {
    inTx(sqlite, (db) => importSnapshot(db, snap, [], now))
    const back = inTx(sqlite, (db) => readSnapshot(db))
    if ((await fingerprintOf(back)) !== snap.head.fingerprint) throw new Error('fingerprint_mismatch: 戻した中身の指紋が写しと違う')
    return sqlite
  } catch (e) {
    closeReporting(sqlite, '取り込んだ SQLite')
    throw e
  }
}

/**
 * 世帯の DO が起きるときと同じに取り込む(表 IM の IM3 の頭の確かめ = 世帯のキー・移行の一覧がコードの頭 → IM4 = 取り込みと残りの移行と外部キーの確かめを 1 つの tx)。
 * 本番の DO がこのファイルを受けるかを、置く前に手元で確かめる(9.7 の 4)
 */
export function openAsStore(snap: Snapshot, householdKey: HouseholdKey, now: string): DatabaseSync {
  const refusal = importRefusal(snap.head, householdKey, MIGRATION_NAMES)
  if (refusal !== null) throw new Error(`${refusal}: 本番の DO がこの取り込みファイルを断る`)
  const pending = pendingMigrations(snap.head.migrations)
  const sqlite = new DatabaseSync(':memory:')
  try {
    inTx(sqlite, (db) => importSnapshot(db, snap, pending, now))
    return sqlite
  } catch (e) {
    closeReporting(sqlite, 'DO と同じに取り込んだ SQLite')
    throw e
  }
}

/** 写しの頭の移行の一覧の後に、コードが持つ残りの移行(DO の起動と同じ規則 = migrationPlan。知らない移行があれば投げる) */
export function pendingMigrations(applied: readonly string[]): MigrationFile[] {
  const plan = migrationPlan(applied, MIGRATION_NAMES)
  if (plan.kind === 'unknown') throw new Error(`migrations_unknown: 写しの移行の一覧がコードの移行の頭と合わない(${applied.join(', ')})`)
  return MIGRATIONS.slice(applied.length)
}

/** 残りの移行を、DO と同じに 1 ファイル 1 トランザクションで当てる(外部キーの違反が残れば投げる = R4) */
export function applyMigrations(sqlite: DatabaseSync, pending: readonly MigrationFile[], now: string) {
  for (const m of pending) inTx(sqlite, (db) => applyMigration(db, m, now))
}

const literal = (v: SqlValue) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`)
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/**
 * 書き出しを戻せる順の .sql にする(表 → 行 → sqlite_sequence → 索引・トリガー・VIEW。今の backup の .sql と同じ並び)。
 * 器の表は入れない(移行の一覧は先頭の注釈に書く)。SQLite と `wrangler d1 execute` のどちらにも流せる
 */
export function snapshotSql(snap: Snapshot): string {
  const lines = [
    `-- 世帯 ${snap.head.householdKey} の写し(出どころ ${snap.head.source}・${snap.head.exportedAt}・指紋 ${snap.head.fingerprint})`,
    `-- 当てた移行: ${snap.head.migrations.join(', ')}`,
    'PRAGMA defer_foreign_keys = true;',
  ]
  for (const o of snap.schema) if (o.type === 'table') lines.push(`${o.sql};`)
  for (const t of snap.tables) {
    const into = `INSERT INTO ${quote(t.name)} (${t.columns.map(quote).join(', ')}) VALUES `
    for (const row of t.rows) lines.push(`${into}(${row.map(literal).join(', ')});`)
  }
  if (snap.head.sqliteSequence.length > 0) {
    lines.push('DELETE FROM sqlite_sequence;')
    for (const [name, seq] of snap.head.sqliteSequence) lines.push(`INSERT INTO sqlite_sequence (name, seq) VALUES (${literal(name)}, ${seq});`)
  }
  for (const o of snap.schema) if (o.type !== 'table') lines.push(`${o.sql};`)
  return `${lines.join('\n')}\n`
}

/** 戻せる順の .sql を新しい手元の SQLite に流し、読み戻した中身(移行の一覧は写しの頭)が写しと同じ指紋になることを確かめる */
export async function checkSnapshotSql(sql: string, snap: Snapshot): Promise<void> {
  const sqlite = new DatabaseSync(':memory:')
  try {
    sqlite.exec(`BEGIN;\n${sql}\nCOMMIT;`) // PRAGMA defer_foreign_keys は取引の中だけ効く
    const back = inTx(sqlite, (db) => readSnapshot(db))
    if ((await fingerprintOf({ ...back, migrations: snap.head.migrations })) !== snap.head.fingerprint) throw new Error('fingerprint_mismatch: .sql から戻した中身の指紋が写しと違う')
  } finally {
    closeReporting(sqlite, '.sql から戻した SQLite')
  }
}

/**
 * 書き出しの時刻が鮮度の幅の外か(古すぎる = STALE_AFTER_MS より前・先すぎる = FUTURE_SKEW_MS より後。ちょうどの値は幅の中。
 * 時刻として読めなければ外 = 気づく側に倒す。先の時刻を通すと、壊れた時刻のまま書き出しが止まっても気づかない)
 */
export const isStale = (exportedAt: string, now: string) => {
  const age = Date.parse(now) - Date.parse(exportedAt)
  return !(age <= STALE_AFTER_MS && age >= -FUTURE_SKEW_MS)
}

/** D1 だけが持つ物(移行の記録・D1 と miniflare の内部の表)。D1 の写しを取り込みファイルと比べるときに除く */
export const isD1Only = (name: string) => name === 'd1_migrations' || name.startsWith('_cf_')

export type ContentDigest = { rows: Record<string, { count: number; hash: string }>; schema: string[] }

/**
 * 表ごとの行の数と hash・表・索引・トリガーの定義(写しの前後を比べる。_cf_ と自動の索引は除く。skip の名前の物と、その sqlite_sequence の行も除く)。
 * 除いた後に行の無い sqlite_sequence は表ごと比べない(移行 0010 の前の D1 では d1_migrations の番号のためだけにあり、取り込んだ先には無い)
 */
export function contentDigest(sqlite: DatabaseSync, skip: (name: string) => boolean = () => false): ContentDigest {
  const objects = (sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all() as { type: string; name: string; sql: string | null }[]).filter(
    (o) => !o.name.startsWith('_cf_') && !o.name.startsWith('sqlite_autoindex_') && !skip(o.name),
  )
  const rows: ContentDigest['rows'] = {}
  for (const t of objects.filter((o) => o.type === 'table')) {
    const lines = (sqlite.prepare(`SELECT * FROM ${quote(t.name)}`).all() as Record<string, unknown>[])
      .filter((r) => t.name !== 'sqlite_sequence' || !skip(String(r.name)))
      .map((r) => JSON.stringify(r, (_k, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)))
      .sort()
    rows[t.name] = { count: lines.length, hash: createHash('sha256').update(lines.join('\n')).digest('hex') }
  }
  const schema = objects.filter((o) => o.sql !== null).map((o) => `${o.type} ${o.name}: ${o.sql}`)
  if (rows.sqlite_sequence?.count === 0) {
    delete rows.sqlite_sequence
    return { rows, schema: schema.filter((x) => !x.startsWith('table sqlite_sequence:')) }
  }
  return { rows, schema }
}

/** 2 つの contentDigest の違い(無ければ空) */
export function digestDifferences(expected: ContentDigest, actual: ContentDigest, from: string, to: string): string[] {
  const problems: string[] = []
  for (const t of new Set([...Object.keys(expected.rows), ...Object.keys(actual.rows)])) {
    const e = expected.rows[t]
    const a = actual.rows[t]
    if (!e || !a || e.hash !== a.hash) problems.push(`${t}: ${from} ${e?.count ?? '無し'} 行 / ${to} ${a?.count ?? '無し'} 行(中身の指紋が違う)`)
  }
  const eSchema = new Set(expected.schema)
  const aSchema = new Set(actual.schema)
  for (const s of eSchema) if (!aSchema.has(s)) problems.push(`${to}に無い定義: ${s.slice(0, 100)}`)
  for (const s of aSchema) if (!eSchema.has(s)) problems.push(`${from}に無い定義: ${s.slice(0, 100)}`)
  return problems
}

/** 書き出し・取り込みファイルの receipt_images の置いた画像(表の行から読む)。表か列が無ければ投げる(黙って 0 枚にしない) */
export function imagesOf(snap: Snapshot): { r2_key: string; byte_size: number }[] {
  const t = snap.tables.find((x) => x.name === 'receipt_images')
  if (!t) throw new Error('receipt_images の表が無い')
  const at = (c: string) => {
    const i = t.columns.indexOf(c)
    if (i < 0) throw new Error(`receipt_images に列 ${c} が無い`)
    return i
  }
  const [stored, key, size] = [at('stored_at'), at('r2_key'), at('byte_size')]
  return t.rows.filter((r) => r[stored] !== null).map((r) => ({ r2_key: String(r[key]), byte_size: Number(r[size]) }))
}
