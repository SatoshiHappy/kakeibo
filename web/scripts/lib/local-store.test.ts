// 手元の写し(scripts/lib/local-store.ts)を合成の写し(scripts/fixtures。家族の記録を使わない)で確かめる。Node で走らせる(vitest.scripts.config.ts)
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { assert, describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../../worker/db/migration-files'
import { bodyOf, fingerprintOf, isBlank, readSnapshot, type Snapshot } from '../../worker/db/store'
import type { TxDb } from '../../worker/db/run'
import { FUTURE_SKEW_MS, applyMigrations, imagesOf, checkSnapshotSql, d1CopySnapshot, inTx, INTERNAL_TABLES, isStale, openAsStore, openSnapshot, parseSnapshotFile, pendingMigrations, snapshotSql, STALE_AFTER_MS } from './local-store'

// D1 の写しを直した取り込みファイル(d1CopySnapshot = check:migrate・check:rows が合成の写しと切り替えの前の写しに使う)が、元の D1 と同じ中身かを比べる部品

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/** D1 だけが持つ物(移行の記録・D1 と miniflare の内部の表)。D1 の写しを取り込みファイルと比べるときに除く */
const isD1Only = (name: string) => name === 'd1_migrations' || name.startsWith('_cf_')

type ContentDigest = { rows: Record<string, { count: number; hash: string }>; schema: string[] }

/**
 * 表ごとの行の数と hash・表・索引・トリガーの定義(写しの前後を比べる。_cf_ と自動の索引は除く。skip の名前の物と、その sqlite_sequence の行も除く)。
 * 除いた後に行の無い sqlite_sequence は表ごと比べない(移行 0010 の前の D1 では d1_migrations の番号のためだけにあり、取り込んだ先には無い)
 */
function contentDigest(sqlite: DatabaseSync, skip: (name: string) => boolean = () => false): ContentDigest {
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
function digestDifferences(expected: ContentDigest, actual: ContentDigest, from: string, to: string): string[] {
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

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url).pathname, 'utf8')
const NOW = '2026-11-29T00:00:00.000Z'

/** 表ごとの行(rowid の順)と表の定義。d1_migrations・器の表・_cf_ を除く(写しの前後で比べる) */
function rowsAndSchema(sqlite: DatabaseSync) {
  const skip = (name: string) => name === 'd1_migrations' || (INTERNAL_TABLES as readonly string[]).includes(name) || name.startsWith('_cf_') || name.startsWith('sqlite_')
  const objects = (sqlite.prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name').all() as { type: string; name: string; sql: string }[]).filter(
    (o) => !skip(o.name),
  )
  const rows = Object.fromEntries(objects.filter((o) => o.type === 'table').map((o) => [o.name, sqlite.prepare(`SELECT * FROM "${o.name}" ORDER BY rowid`).all()]))
  return { rows, schema: objects }
}

/** D1 の写しをそのまま(外部キーの検査を切って)流した SQLite = 比べる元 */
function rawDb(sql: string) {
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false })
  sqlite.exec(sql)
  return sqlite
}

/** 手元の SQLite の今の中身から、DO の書き出しと同じ形の写しを作る(移行を当てた後の写しの確かめに使う) */
async function exportOf(sqlite: DatabaseSync): Promise<Snapshot> {
  const body = inTx(sqlite, (db) => readSnapshot(db))
  return {
    head: { format: 1, householdKey: 'family', migrations: body.migrations, sqliteSequence: body.sqliteSequence, source: 'export', codeVersion: 'test', exportedAt: NOW, fingerprint: await fingerprintOf(body) },
    schema: body.schema,
    tables: body.tables,
  }
}

describe('手元の写し(基盤 §9.5)', () => {
  for (const name of ['ledger-before-0004.sql', 'ledger-before-0010.sql']) {
    it(`D1 の写しを d1_copy に直す: d1_migrations は頭の移行の一覧に・表の定義は sqlite_master のまま・行は同じ(${name})`, async () => {
      const sql = fixture(name)
      const raw = rawDb(sql)
      const d1Names = (raw.prepare('SELECT name FROM d1_migrations ORDER BY id').all() as { name: string }[]).map((r) => r.name.replace(/\.sql$/, ''))
      const snap = await d1CopySnapshot(sql, 'family', NOW)
      expect(snap.head.source).toBe('d1_copy')
      expect(snap.head.householdKey).toBe('family')
      expect(snap.head.migrations).toEqual(d1Names)
      expect(snap.head.migrations).toEqual(MIGRATIONS.slice(0, d1Names.length).map((m) => m.name))
      expect(snap.schema.some((o) => o.name === 'd1_migrations')).toBe(false)
      expect(snap.tables.some((t) => t.name === 'd1_migrations')).toBe(false)
      expect(snap.head.sqliteSequence.some(([n]) => n === 'd1_migrations')).toBe(false)
      expect(snap.head.fingerprint).toBe(await fingerprintOf(bodyOf(snap)))

      // DO と同じ取り込みで戻すと、元の写しと表の定義・行が同じ
      const opened = await openSnapshot(snap, NOW)
      const want = rowsAndSchema(raw)
      expect(rowsAndSchema(opened)).toEqual(want)
      expect(Object.keys(want.rows).length).toBeGreaterThan(10)
      expect(Object.values(want.rows).some((r) => r.length > 0)).toBe(true)

      // ファイルに書いて読み直しても同じ(形と指紋の確かめを通る)
      expect(await parseSnapshotFile(JSON.stringify(snap))).toEqual(snap)

      // 残りの移行を DO と同じに当てられ、外部キーの違反が無い
      const pending = pendingMigrations(snap.head.migrations)
      expect(pending.map((m) => m.name)).toEqual(MIGRATIONS.slice(d1Names.length).map((m) => m.name))
      applyMigrations(opened, pending, NOW)
      expect(inTx(opened, (db) => readSnapshot(db)).migrations).toEqual(MIGRATIONS.map((m) => m.name))
      expect(opened.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      opened.close()
      raw.close()
    })
  }

  it('戻せる順の .sql: 書き出し(sqlite_sequence・索引・トリガーを持つ今の形)から作り、流すと同じ指紋に戻る', async () => {
    const opened = await openSnapshot(await d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW), NOW)
    applyMigrations(opened, pendingMigrations(inTx(opened, (db) => readSnapshot(db)).migrations), NOW)
    const snap = await exportOf(opened)
    expect(snap.head.sqliteSequence.length).toBeGreaterThan(0)
    expect(snap.schema.some((o) => o.type === 'trigger')).toBe(true)
    const sql = snapshotSql(snap)
    await checkSnapshotSql(sql, snap)
    // 中身を 1 文字でも変えると指紋が合わない(確かめが空振りしない)
    const row = snap.tables.find((t) => t.rows.some((r) => r.some((v) => typeof v === 'string')))
    assert(row)
    const tampered = sql.replace(/'([^']+)'\);\n/, "'$1x');\n")
    expect(tampered).not.toBe(sql)
    await expect(checkSnapshotSql(tampered, snap)).rejects.toThrow('fingerprint_mismatch')
    // 戻せる順の .sql は D1 の写しでない(移行の記録が無い)ので d1_copy に直さない(移行の前と読み違えない)
    await expect(d1CopySnapshot(sql, 'family', NOW)).rejects.toThrow('not_d1_copy')
    // DO と同じ取り込みでも戻る(書き出しを取り込みファイルとして次の名前に置く戻し = §9.5)
    const again = await openSnapshot(snap, NOW)
    expect(rowsAndSchema(again)).toEqual(rowsAndSchema(opened))
    again.close()
    opened.close()
  })

  it('頭の指紋が中身と合わないファイルは読まない', async () => {
    const snap = await d1CopySnapshot(fixture('ledger-before-0004.sql'), 'family', NOW)
    const t = snap.tables.find((x) => x.rows.length > 0)
    assert(t)
    const changed = { ...snap, tables: snap.tables.map((x) => (x === t ? { ...x, rows: x.rows.slice(1) } : x)) }
    await expect(parseSnapshotFile(JSON.stringify(changed))).rejects.toThrow('fingerprint_mismatch')
  })

  it('画像の行: 置いた画像(stored_at がある行)だけを返し、表か列が無ければ投げる(黙って 0 枚にしない)', async () => {
    const opened = await openSnapshot(await d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW), NOW)
    const snap = await exportOf(opened)
    opened.close()
    const t = snap.tables.find((x) => x.name === 'receipt_images')
    assert(t)
    const col = (c: string) => t.columns.indexOf(c)
    const row = (key: string, stored: string | null) => t.columns.map((c) => (c === 'r2_key' ? key : c === 'stored_at' ? stored : c === 'byte_size' ? 12 : c === 'id' ? key.length : null))
    const withRows = { ...snap, tables: snap.tables.map((x) => (x === t ? { ...x, rows: [row('a/1.jpg', NOW), row('b/22.jpg', null)] } : x)) }
    expect(col('stored_at')).toBeGreaterThanOrEqual(0)
    expect(imagesOf(withRows)).toEqual([{ r2_key: 'a/1.jpg', byte_size: 12 }])
    expect(() => imagesOf({ ...snap, tables: snap.tables.filter((x) => x !== t) })).toThrow('receipt_images の表が無い')
    expect(() => imagesOf({ ...snap, tables: snap.tables.map((x) => (x === t ? { ...x, columns: x.columns.filter((c) => c !== 'byte_size') } : x)) })).toThrow('byte_size')
  })

  it('写しの移行の一覧がコードの移行の頭と合わなければ当てない', () => {
    expect(() => pendingMigrations(['0001_init', '0099_unknown'])).toThrow('migrations_unknown')
    expect(pendingMigrations(MIGRATIONS.map((m) => m.name))).toEqual([])
  })

  it('書き出しの時刻が 2 日より古いか 5 分より先なら鮮度の外(ちょうどの値は中・読めない時刻は外)', () => {
    const at = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString()
    expect(isStale(at(STALE_AFTER_MS - 1), NOW)).toBe(false)
    expect(isStale(at(STALE_AFTER_MS), NOW)).toBe(false)
    expect(isStale(at(STALE_AFTER_MS + 1), NOW)).toBe(true)
    expect(isStale(at(-FUTURE_SKEW_MS + 1), NOW)).toBe(false)
    expect(isStale(at(-FUTURE_SKEW_MS), NOW)).toBe(false)
    expect(isStale(at(-FUTURE_SKEW_MS - 1), NOW)).toBe(true)
    expect(isStale('2099-01-01T00:00:00Z', NOW)).toBe(true)
    expect(isStale('not a time', NOW)).toBe(true)
  })

  it('sqlite_sequence を持つ今の形の D1 の写しも d1_copy に直せ、中身は DO の書き出しとちょうど同じ(同じ指紋)', async () => {
    const opened = await openSnapshot(await d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW), NOW)
    applyMigrations(opened, pendingMigrations(inTx(opened, (db) => readSnapshot(db)).migrations), NOW)
    const exported = await exportOf(opened)
    opened.close()
    expect(exported.head.sqliteSequence.length).toBeGreaterThan(0)
    // D1 の写しの形 = 戻せる順の .sql + D1 の移行の記録(AUTOINCREMENT の表。番号の行も持つ)
    const d1 = `${snapshotSql(exported)}CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
${exported.head.migrations.map((m, i) => `INSERT INTO d1_migrations (id, name) VALUES (${i + 1}, '${m}.sql');`).join('\n')}
`
    const copy = await d1CopySnapshot(d1, 'family', NOW)
    expect(copy.head.sqliteSequence).toEqual(exported.head.sqliteSequence)
    expect(copy.head.migrations).toEqual(exported.head.migrations)
    expect(copy.head.fingerprint).toBe(exported.head.fingerprint)
    // D1 の写しとの比べ: D1 だけの物と器の表を除けば同じ。番号の行を 1 つ消すと違いとして出る
    const raw = rawDb(d1)
    const back = await openSnapshot(copy, NOW)
    expect(digestDifferences(contentDigest(raw, isD1Only), contentDigest(back, (n) => (INTERNAL_TABLES as readonly string[]).includes(n)), '元', '先')).toEqual([])
    back.exec("DELETE FROM sqlite_sequence WHERE name = 'entries'")
    expect(digestDifferences(contentDigest(raw, isD1Only), contentDigest(back, (n) => (INTERNAL_TABLES as readonly string[]).includes(n)), '元', '先')).toEqual([
      expect.stringContaining('sqlite_sequence'),
    ])
    back.close()
    raw.close()
  })

  it('D1 の写しとの比べ: 移行 0010 の前の D1(番号の行は d1_migrations だけ)は、行の無い sqlite_sequence を表ごと比べない', async () => {
    const sql = fixture('ledger-before-0010.sql')
    const raw = rawDb(sql)
    const back = await openSnapshot(await d1CopySnapshot(sql, 'family', NOW), NOW)
    const before = contentDigest(raw, isD1Only)
    expect(before.rows.sqlite_sequence).toBeUndefined()
    expect(before.schema.some((x) => x.startsWith('table sqlite_sequence:'))).toBe(false)
    expect(digestDifferences(before, contentDigest(back, (n) => (INTERNAL_TABLES as readonly string[]).includes(n)), '元', '先')).toEqual([])
    back.close()
    raw.close()
  })

  it('DO と同じ取り込み: 世帯のキーと移行の一覧を確かめ、残りの移行まで 1 つの tx で当てる', async () => {
    const snap = await d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const store = openAsStore(snap, 'family', NOW)
    expect(inTx(store, (db) => readSnapshot(db)).migrations).toEqual(MIGRATIONS.map((m) => m.name))
    store.close()
    expect(() => openAsStore(snap, 'mother', NOW)).toThrow('household_key_mismatch')
    const unknown = { ...snap, head: { ...snap.head, migrations: [...snap.head.migrations.slice(0, -1), '0009_hotfix'] } }
    expect(() => openAsStore(unknown, 'family', NOW)).toThrow('migrations_not_prefix')
  })
})

describe('手元の tx(inTx)は DO の tx と同じ約束', () => {
  const fresh = () => {
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec('CREATE TABLE t (x TEXT)')
    return sqlite
  }
  const count = (sqlite: DatabaseSync) => (sqlite.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n

  it('複数の文は全部を流し、束ねる値があれば断る。文字の値の中の ; は 1 つの文', () => {
    const sqlite = fresh()
    inTx(sqlite, (db) => db.query("INSERT INTO t VALUES ('a');\n-- 注釈\nINSERT INTO t VALUES ('b');"))
    expect(count(sqlite)).toBe(2)
    expect(() => inTx(sqlite, (db) => db.query('INSERT INTO t VALUES (?); INSERT INTO t VALUES (?)', 'c', 'd'))).toThrow('束ねる値を持てない')
    expect(count(sqlite)).toBe(2)
    expect(inTx(sqlite, (db) => db.query("SELECT 'a; b' AS s"))).toEqual([{ s: 'a; b' }])
    expect(inTx(sqlite, (db) => db.query('-- 注釈だけ\n/* x */'))).toEqual([])
  })

  it('束ねられない値・Promise を返す callback・callback の外のハンドルは断り、投げたら全部戻す', () => {
    const sqlite = fresh()
    expect(() => inTx(sqlite, (db) => db.query('INSERT INTO t VALUES (?)', true as unknown as string))).toThrow('束ねられない値')
    expect(() => inTx(sqlite, (db) => Promise.resolve(db.query("INSERT INTO t VALUES ('p')")) as never)).toThrow('Promise')
    expect(count(sqlite)).toBe(0)
    let kept: TxDb | undefined
    inTx(sqlite, (db) => {
      kept = db
    })
    assert(kept)
    const outside = kept
    expect(() => outside.query('SELECT 1')).toThrow('外')
    expect(() =>
      inTx(sqlite, (db) => {
        db.query("INSERT INTO t VALUES ('z')")
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(count(sqlite)).toBe(0)
  })
})

describe('まっさらの判定(表 IM)が数えない物', () => {
  it('手元の開発サーバー(miniflare)が名前で取った DO に作る表 __miniflare_do_name は数えず、書き出しにも入れない(数えると手元の DO が取り込みファイルを読まない)', () => {
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec('CREATE TABLE __miniflare_do_name (name TEXT)')
    expect(inTx(sqlite, (db) => isBlank(db))).toBe(true)
    expect(inTx(sqlite, (db) => readSnapshot(db)).schema.map((o) => o.name)).not.toContain('__miniflare_do_name')
    sqlite.close()
  })
})
