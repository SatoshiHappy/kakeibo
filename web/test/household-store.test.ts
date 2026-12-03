// 世帯の DO の器(基盤 §9.2 の R1・R5・§9.4・表 IM・§9.5 の書き出し)。本番の要求はまだ D1(S2.5b まで)なので、DO を直に呼んで確かめる
import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { assert, describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../worker/db/migration-files'
import { tx } from '../worker/db/run'
import type { TxDb } from '../worker/db/run'
import type { Snapshot } from '../worker/db/store'
import { inStore } from './db'

const stub = (name: string) => env.HOUSEHOLD.getByName(name)
const codeMigrations = MIGRATIONS.map((m) => m.name)

/** 行の無い取り込みファイル(blank。頭だけ。人は取り込んだ後に sql で足す) */
const blank = (householdKey: string, migrations: string[] = []): Snapshot => ({
  head: { format: 1, householdKey, migrations, sqliteSequence: [], source: 'blank', codeVersion: 'test', exportedAt: '2026-11-28T00:00:00.000Z', fingerprint: '' },
  schema: [],
  tables: [],
})
/** 中身を持つ取り込みファイル(出どころ export。blank は頭だけ = 表 IM) */
const shaped = (householdKey: string, migrations: string[] = []): Snapshot => {
  const b = blank(householdKey, migrations)
  return { ...b, head: { ...b.head, source: 'export' } }
}
const putImport = (name: string, body: unknown) => env.OPS.put(`imports/${name}.json`, typeof body === 'string' ? body : JSON.stringify(body))
const latest = async (name: string): Promise<Snapshot> => {
  const obj = await env.OPS.get(`backups/${name}/latest.json`)
  assert(obj, `backups/${name}/latest.json が無い`)
  return obj.json<Snapshot>()
}
/** DO の SQLite の表・索引(DO の内部 = _cf_ を除く)。何も作っていなければ空 */
const storeObjects = async (name: string) =>
  (await inStore(name, 'SELECT name FROM sqlite_master')).map((r) => String(r.name)).filter((n) => !n.startsWith('_cf_'))
/** 表 IM で投げた起動は、呼び出しに誤りを返す(次の呼び出しがまたやり直す)。RPC の Promise は await で受ける(expect の rejects に渡すと受けきれない) */
async function bootFails(name: string, message: string) {
  let error: unknown = null
  try {
    await stub(name).exportNow()
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toContain(message)
}

describe('表 IM DO が起きるときの取り込み', () => {
  it('IM2 まっさらで取り込みファイルが無い → 投げて何も作らない。ファイルを置くと次に起きたときに取り込む', async () => {
    await bootFails('family-21', 'import_missing')
    // 何も作らない(器の表も作らない = 起こした名前を使えなくしない)
    expect(await storeObjects('family-21')).toEqual([])
    await putImport('family-21', blank('family'))
    const r = await stub('family-21').exportNow()
    expect(r.key).toMatch(/^backups\/family-21\/.+\.json$/)
  })

  it('IM3 世帯のキーが違う・形が違う・移行の一覧が頭からの並びでない → 投げて何も作らない(直したファイルでまっさらから取り込める)', async () => {
    await putImport('mother-31', blank('family'))
    await bootFails('mother-31', 'household_key_mismatch')
    await putImport('mother-31', '{"x":1}')
    await bootFails('mother-31', 'import_invalid')
    await putImport('mother-31', shaped('mother', ['9999_future']))
    await bootFails('mother-31', 'migrations_not_prefix')
    await putImport('mother-31', '{"head":')
    await bootFails('mother-31', 'import_invalid') // JSON でない(誤りの文に中身を出さない)
    const withTable = (t: Snapshot['tables'][number], schema: Snapshot['schema']) => ({ ...shaped('mother'), schema, tables: [t] })
    const usersTable = { type: 'table' as const, name: 'users', sql: 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)' }
    await putImport('mother-31', withTable({ name: 'users', columns: ['id', 'email'], rows: [[1]] }, [usersTable]))
    await bootFails('mother-31', 'import_invalid') // 列の数と合わない行
    await putImport('mother-31', withTable({ name: 'other', columns: ['id'], rows: [[1]] }, [usersTable]))
    await bootFails('mother-31', 'import_invalid') // schema に無い表の行
    await putImport('mother-31', withTable({ name: '_kakeibo_meta', columns: ['key', 'value'], rows: [['after_import', 'x']] }, [{ type: 'table', name: '_kakeibo_meta', sql: 'CREATE TABLE _kakeibo_meta (key TEXT, value TEXT)' }]))
    await bootFails('mother-31', 'import_invalid') // 器の表をファイルが書き換えない
    // 名札のとおりの物だけを作る(複数の文の sql・名札と違う物 = import_schema_mismatch。器の表に触れる = 中身の照らし)
    await putImport('mother-31', { ...shaped('mother'), schema: [{ type: 'index', name: 'i', sql: "CREATE TABLE t (x); INSERT INTO _kakeibo_migrations (name, applied_at) VALUES ('zzzz', 'x')" }] })
    await bootFails('mother-31', 'import_schema_mismatch')
    // 出どころ blank は頭だけ(写しを blank と名乗らせない = 表 OW の OW7)
    await putImport('mother-31', { ...blank('mother'), schema: [{ type: 'table', name: 'a', sql: 'CREATE TABLE a (x)' }], tables: [{ name: 'a', columns: ['x'], rows: [] }] })
    await bootFails('mother-31', 'import_invalid')
    await putImport('mother-31', { ...shaped('mother'), schema: [{ type: 'table', name: 'a', sql: 'CREATE TABLE b (x)' }] })
    await bootFails('mother-31', 'import_schema_mismatch')
    expect(await storeObjects('mother-31')).toEqual([])
    await putImport('mother-31', blank('mother'))
    await stub('mother-31').exportNow()
    expect((await latest('mother-31')).head.migrations).toEqual(codeMigrations)
  })

  it('IM4 器の表の上のトリガーを持つ書き出しも取り込める(器の表はトリガーを作る前に書く)。トリガーは書き出しに出る', async () => {
    const trigger = { type: 'trigger', name: 'tg', sql: "CREATE TRIGGER tg AFTER INSERT ON _kakeibo_migrations BEGIN INSERT OR REPLACE INTO _kakeibo_meta (key, value) VALUES ('k', 'v'); END" }
    await putImport('family-47', { ...shaped('family'), schema: [trigger] })
    await stub('family-47').exportNow()
    const first = await latest('family-47')
    expect(first.schema.map((o) => o.name)).toContain('tg')
    // その書き出しを次の名前に取り込める(戻しの道が閉じない)
    await putImport('family-48', { ...first, head: { ...first.head, householdKey: 'family' } })
    await stub('family-48').exportNow()
    expect((await latest('family-48')).head.fingerprint).toBe(first.head.fingerprint)
  })

  it('IM3 sqlite_sequence が行に足りない(頭に無い・最大の id より小さい)・schema に無い表・AUTOINCREMENT でない表を指す・名前が重なる・値が書き出しに出せない(小数・大きな整数)→ 投げて何も作らない', async () => {
    const table = { type: 'table', name: 'seqt', sql: 'CREATE TABLE seqt (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT) STRICT' }
    const withSeq = (sqliteSequence: [string, number][], rows: (string | number | null)[][] = [[5, 'a']]) => ({
      ...shaped('family'),
      head: { ...shaped('family').head, sqliteSequence },
      schema: [table],
      tables: [{ name: 'seqt', columns: ['id', 'x'], rows }],
    })
    await putImport('family-49', withSeq([]))
    await bootFails('family-49', 'import_sequence_mismatch')
    await putImport('family-49', withSeq([['seqt', 3]]))
    await bootFails('family-49', 'import_sequence_mismatch')
    await putImport('family-49', withSeq([['seqt', 9], ['nothere', 1]]))
    await bootFails('family-49', 'import_invalid')
    // 重なる名前・AUTOINCREMENT でない表を指す(書き出しが出さない形)
    await putImport('family-49', withSeq([['seqt', 3], ['seqt', 9]]))
    await bootFails('family-49', 'import_invalid')
    await putImport('family-49', { ...withSeq([['plain', 9]]), schema: [table, { type: 'table', name: 'plain', sql: 'CREATE TABLE plain (id INTEGER PRIMARY KEY, x TEXT) STRICT' }] })
    await bootFails('family-49', 'import_invalid')
    await putImport('family-49', withSeq([['seqt', 9]], [[5, 1.5]]))
    await bootFails('family-49', 'import_invalid')
    await putImport('family-49', withSeq([['seqt', 2 ** 53]]))
    await bootFails('family-49', 'import_invalid')
    expect(await storeObjects('family-49')).toEqual([])
  })

  it('IM4 sqlite_sequence は頭の値に置き換える(消した id を使い直さない = 最大の id より大きい値を保つ)', async () => {
    const table = { type: 'table', name: 'seqt', sql: 'CREATE TABLE seqt (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT) STRICT' }
    await putImport('family-50', { ...shaped('family'), head: { ...shaped('family').head, sqliteSequence: [['seqt', 9]] }, schema: [table], tables: [{ name: 'seqt', columns: ['id', 'x'], rows: [[5, 'a']] }] })
    await stub('family-50').exportNow()
    expect((await latest('family-50')).head.sqliteSequence).toContainEqual(['seqt', 9])
  })

  it('IM4 AUTOINCREMENT の表が空(行を全部消した = 頭に値がある・一度も入れていない = 頭に無い)の書き出しも取り込め、次の id は頭の値の次', async () => {
    const table = { type: 'table', name: 'seqt', sql: 'CREATE TABLE seqt (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT) STRICT' }
    const file = (sqliteSequence: [string, number][]) => ({ ...shaped('family'), head: { ...shaped('family').head, sqliteSequence }, schema: [table], tables: [{ name: 'seqt', columns: ['id', 'x'], rows: [] }] })
    await putImport('family-53', file([['seqt', 7]]))
    await stub('family-53').exportNow()
    expect(await inStore('family-53', "INSERT INTO seqt (x) VALUES ('n')", 'SELECT max(id) AS id FROM seqt')).toEqual([{ id: 8 }])
    await putImport('family-54', file([]))
    await stub('family-54').exportNow()
    expect((await latest('family-54')).head.sqliteSequence.find(([name]) => name === 'seqt')).toBeUndefined()
    expect(await inStore('family-54', "INSERT INTO seqt (x) VALUES ('n')", "SELECT max(id) AS id, (SELECT seq FROM sqlite_sequence WHERE name = 'seqt') AS seq FROM seqt")).toEqual([{ id: 1, seq: 1 }])
  })

  it('IM3 読み戻した行と sqlite_sequence がファイルと違う(同じ表が 2 つ・表が欠ける・列が欠ける・型が変わる値・振られた id)→ 投げて何も作らない', async () => {
    const seqt = { type: 'table', name: 'seqt', sql: 'CREATE TABLE seqt (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT NOT NULL DEFAULT \'\') STRICT' }
    const file = (tables: Snapshot['tables'], sqliteSequence: [string, number][] = [['seqt', 9]]) => ({ ...shaped('family'), head: { ...shaped('family').head, sqliteSequence }, schema: [seqt], tables })
    const rows = [[5, 'a']]
    for (const bad of [
      file([{ name: 'seqt', columns: ['id', 'x'], rows }, { name: 'seqt', columns: ['id', 'x'], rows: [[6, 'b']] }]),
      file([]),
      file([{ name: 'seqt', columns: ['id'], rows: [[5]] }]),
      file([{ name: 'seqt', columns: ['id', 'x'], rows: [['5', 'a']] }]),
      file([{ name: 'seqt', columns: ['id', 'x'], rows: [[null, 'a']] }]),
    ]) {
      await putImport('family-55', bad)
      await bootFails('family-55', 'import_rows_mismatch')
    }
    expect(await storeObjects('family-55')).toEqual([])
    // AUTOINCREMENT の語が文字の値の中にだけある表は AUTOINCREMENT の表でない(sqlite_sequence を指せない)
    const plain = { type: 'table', name: 'plain', sql: "CREATE TABLE plain (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'AUTOINCREMENT') STRICT" }
    await putImport('family-55', { ...shaped('family'), head: { ...shaped('family').head, sqliteSequence: [['plain', 9]] }, schema: [plain], tables: [{ name: 'plain', columns: ['id', 'note'], rows: [] }] })
    await bootFails('family-55', 'import_invalid')
    // 閉じていない注釈の中の語も見ない
    await putImport('family-55', { ...shaped('family'), head: { ...shaped('family').head, sqliteSequence: [['plain', 9]] }, schema: [{ ...plain, sql: 'CREATE TABLE plain (id INTEGER PRIMARY KEY, note TEXT) STRICT /* AUTOINCREMENT' }], tables: [{ name: 'plain', columns: ['id', 'note'], rows: [] }] })
    await bootFails('family-55', 'import_invalid')
    // 書き出しに出せない形に変わる値(型の緩い列の '1.5' は小数になる)も、読み戻しの違いとして断る
    const loose = { type: 'table', name: 'loose', sql: 'CREATE TABLE loose (id INTEGER PRIMARY KEY, n INTEGER)' }
    await putImport('family-55', { ...shaped('family'), schema: [loose], tables: [{ name: 'loose', columns: ['id', 'n'], rows: [[1, '1.5']] }] })
    await bootFails('family-55', 'import_rows_mismatch')
  })

  it('IM4 器の 3 つの表のほかの _kakeibo_ の名前は、家族の記録と同じに取り込み、書き出しに出す(隠れた状態を作らない)', async () => {
    await putImport('family-46', { ...shaped('family'), schema: [{ type: 'table', name: '_kakeibo_x', sql: 'CREATE TABLE _kakeibo_x (x)' }], tables: [{ name: '_kakeibo_x', columns: ['x'], rows: [] }] })
    await stub('family-46').exportNow()
    expect((await latest('family-46')).schema.map((o) => o.name)).toContain('_kakeibo_x')
  })

  it('IM4 行の無いファイル → 移行を全部当てて書き出し、取り込みファイルをどける', async () => {
    await putImport('family-41', blank('family'))
    await stub('family-41').exportNow()
    const snap = await latest('family-41')
    expect(snap.head).toMatchObject({ householdKey: 'family', source: 'export', migrations: codeMigrations })
    expect(snap.tables.map((t) => t.name)).toContain('entries')
    expect(await env.OPS.get('imports/family-41.json')).toBeNull()
    expect((await env.OPS.list({ prefix: 'imports/done/family-41-' })).objects).toHaveLength(1)
  })

  it('IM4 書き出しを別の名前に取り込むと同じ中身になる(子の表が親より先に並ぶ行 = 外部キーの検査を確定まで遅らせる)', async () => {
    await putImport('family-42', blank('family'))
    // entries(名前の順で users より先)の行が users を指す
    await inStore(
      'family-42',
      "INSERT INTO users (id, email, display_name, created_at) VALUES (7, 'a@example.com', 'A', '2026-11-01T00:00:00.000Z')",
      `INSERT INTO entries (kind, origin, client_request_id, occurred_on, amount, store_name, payment_method, registered_by, created_at, updated_at)
       VALUES ('expense', 'person', 'r1', '2026-11-01', NULL, '店', 'cash', 7, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
    )
    const a = await stub('family-42').exportNow()
    const snapA = await latest('family-42')
    await putImport('family-43', snapA)
    const b = await stub('family-43').exportNow()
    expect(b.fingerprint).toBe(a.fingerprint)
    const snapB = await latest('family-43')
    expect(snapB.tables).toEqual(snapA.tables)
    expect(snapB.head.sqliteSequence).toEqual(snapA.head.sqliteSequence)
  })

  it('IM4 外部キーの違反が残る取り込みファイル → 投げて何も作らない', async () => {
    await putImport('family-44', blank('family'))
    await stub('family-44').exportNow()
    const snap = await latest('family-44')
    const entries = snap.tables.find((t) => t.name === 'entries')
    assert(entries)
    const row = entries.columns.map((c) =>
      ({ id: 1, kind: 'expense', origin: 'person', client_request_id: 'r', occurred_on: '2026-11-01', store_name: '店', payment_method: 'cash', registered_by: 99, created_at: 'x', updated_at: 'x' })[c] ?? null,
    )
    entries.rows.push(row) // users に 99 は無い
    await putImport('family-45', snap)
    await bootFails('family-45', 'foreign_key_check')
  })

  it('IM1 表がある DO にコードの知らない移行の行がある → 投げる(前の版のコードを新しい表で動かさない)', async () => {
    await putImport('family-11', blank('family'))
    await inStore('family-11', "INSERT INTO _kakeibo_migrations (name, applied_at) VALUES ('9999_future', 'x')")
    await evictDurableObject(stub('family-11'))
    await bootFails('family-11', 'migration_unknown')
  })

  it('IM1 表がある DO にまだ当てていない移行がある → 書き出してから(戻しの元)、1 ファイルずつ当てる', async () => {
    const last = codeMigrations.at(-1)
    expect(last).toBe('0020_drop_stock') // 下で手で戻す移行(在庫の表を消す。items の作り直しは前の形の列が無くても通る)
    await putImport('family-12', blank('family'))
    await stub('family-12').exportNow()
    // 最後の移行の前の形に戻す(DO が古い版のまま止まっていて、新しい版を出した場面)。在庫の 2 つの表を空で置き直す(0001 の形)
    await inStore(
      'family-12',
      'CREATE TABLE stock_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, notify_days INTEGER NOT NULL, retired_at TEXT, alerted_at TEXT, created_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL) STRICT',
      'CREATE TABLE stock_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL REFERENCES stock_items(id), kind TEXT NOT NULL, delta INTEGER NOT NULL, moved_at TEXT NOT NULL) STRICT',
      `DELETE FROM _kakeibo_migrations WHERE name = '${last}'`,
    )
    // 起こし直すと、起動が当てる前に書き出す(戻した形 = 最後の前の一覧を持つ履歴は、この起動の書き出しだけが作る)
    await evictDurableObject(stub('family-12'))
    await stub('family-12').exportNow()
    const history = (await env.OPS.list({ prefix: 'backups/family-12/' })).objects.map((o) => o.key).filter((k) => !k.endsWith('latest.json')).sort()
    const heads = await Promise.all(history.map(async (k) => (await (await env.OPS.get(k))?.json<Snapshot>())?.head.migrations.at(-1)))
    // 取り込みの後(全部)→ 移行の前の書き出し(最後の前)→ 当てた後(全部)。移行の前の書き出しは当てた後の書き出しに上書きされない
    expect(heads).toEqual([last, codeMigrations.at(-2), last])
    expect((await latest('family-12')).head.migrations).toEqual(codeMigrations)
  })

  it('取り込みは確定したが、その後の書き出し・どけるが済んでいない → 次の起動がやり直す', async () => {
    await putImport('family-13', blank('family'))
    await stub('family-13').exportNow()
    // 前の起動が書き出しの前に止まった形にする(印を戻し、書き出しを消し、取り込みファイルを置き直す)
    await inStore('family-13', "INSERT INTO _kakeibo_meta (key, value) VALUES ('after_import', 'x')")
    const keys = (await env.OPS.list({ prefix: 'backups/family-13/' })).objects.map((o) => o.key)
    await env.OPS.delete(keys)
    await putImport('family-13', blank('family'))
    await evictDurableObject(stub('family-13'))
    await stub('family-13').exportNow()
    expect(await env.OPS.get('imports/family-13.json')).toBeNull()
    expect((await env.OPS.list({ prefix: 'backups/family-13/' })).objects.length).toBeGreaterThan(0)
    expect(await inStore('family-13', "SELECT value FROM _kakeibo_meta WHERE key = 'after_import'")).toEqual([])
  })
})

describe('書き出し(基盤 §9.5)', () => {
  it('指紋が前と同じなら履歴に置かず、同じ指紋の前の履歴のキーを返す。latest.json は置き直す', async () => {
    await putImport('family-51', blank('family'))
    const first = await stub('family-51').exportNow() // 取り込みの後の書き出しと同じ中身
    const again = await stub('family-51').exportNow()
    expect(again).toEqual(first)
    const history = (await env.OPS.list({ prefix: 'backups/family-51/' })).objects.map((o) => o.key).filter((k) => !k.endsWith('latest.json'))
    expect(history).toEqual([first.key])
  })
})

describe('1 つのトランザクション(基盤 §9.2)', () => {
  it('R1 callback が Promise を返したら中で投げて全部を戻す・ハンドルは callback の外で使えない', async () => {
    await putImport('family-61', blank('family'))
    await runInDurableObject(stub('family-61'), (_i, state) => {
      const insert = (db: { query: (s: string) => unknown }) => db.query("INSERT INTO users (id, email, display_name, created_at) VALUES (8, 'b@example.com', 'B', 'x')")
      // 型は Promise を返す callback を断る(実行の時にも断ることを確かめるため、型の検査を外して渡す)
      const asyncFn = (async (db: { query: (s: string) => unknown }) => insert(db)) as unknown as (db: TxDb) => never
      expect(() => tx(state.storage, asyncFn)).toThrow('Promise を返した')
      let leaked: { query: (s: string) => unknown } | null = null
      tx(state.storage, (db) => {
        leaked = db
      })
      expect(() => leaked?.query('SELECT 1')).toThrow('callback の外')
      expect(tx(state.storage, (db) => db.query('SELECT id FROM users WHERE id = 8'))).toEqual([])
    })
  })

  it('R2 callback の中で投げたら書いた分も全部戻る', async () => {
    await putImport('family-62', blank('family'))
    await runInDurableObject(stub('family-62'), (_i, state) => {
      expect(() =>
        tx(state.storage, (db) => {
          db.query("INSERT INTO users (id, email, display_name, created_at) VALUES (9, 'c@example.com', 'C', 'x')")
          throw new Error('断る')
        }),
      ).toThrow('断る')
      expect(tx(state.storage, (db) => db.query('SELECT id FROM users WHERE id = 9'))).toEqual([])
    })
  })

  it('R5 boolean・object の束ねる値は断る(黙って文字で入れない)。changes・lastRowId は直前の書く文の値(changes は文が直に変えた行だけ。トリガー・CASCADE が変えた行は数えない = D1 の meta.changes と違う。lastRowId は文が足した行)', async () => {
    await putImport('family-63', blank('family'))
    await runInDurableObject(stub('family-63'), (_i, state) => {
      tx(state.storage, (db) => {
        const query = db.query as (sql: string, ...binds: unknown[]) => unknown
        expect(() => query("SELECT ? AS v", true)).toThrow('束ねられない値')
        expect(() => query("SELECT ? AS v", {})).toThrow('束ねられない値')
        // users の行を足すとトリガー users_wallet が assets にも 1 行足す
        db.query("INSERT INTO users (email, display_name, created_at) VALUES ('d@example.com', 'D', 'x')")
        expect(db.changes()).toBe(1)
        expect(db.lastRowId()).toBe(db.query("SELECT id FROM users WHERE email = 'd@example.com'")[0]?.id)
        expect(db.query("SELECT count(*) AS n FROM assets a JOIN users u ON u.id = a.owner_id WHERE u.email = 'd@example.com'")[0]?.n).toBe(1)
      })
    })
  })
})

describe('移行のファイルと DO の宣言(基盤 §9.3・§9.4)', () => {
  it('移行のファイルは rowid の無い表を作らない(書き出しは rowid の順に読む = 作ると、以後の書き出しと移行の前の書き出しが全部止まる)', () => {
    for (const m of MIGRATIONS) expect(m.sql, m.name).not.toMatch(/WITHOUT\s+ROWID/i)
  })

  it('移行のファイルは 100 KB 未満で BEGIN・COMMIT を書かない(DO の exec の上限・DO が断る)', () => {
    expect(MIGRATIONS.length).toBeGreaterThan(0)
    for (const m of MIGRATIONS) {
      expect(new TextEncoder().encode(m.sql).length, m.name).toBeLessThan(100 * 1024)
      // トリガーの本体の BEGIN … END は当たらない(文の初めの BEGIN [種類] [TRANSACTION]; と COMMIT・ROLLBACK・SAVEPOINT・RELEASE だけを見る)
      expect(m.sql, m.name).not.toMatch(/(^|;)\s*(BEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?\s*;|COMMIT\b|END\s+TRANSACTION\b|ROLLBACK\b|SAVEPOINT\b|RELEASE\b)/im)
    }
  })

  it('DO のクラスの名前と宣言・すぐ替える切り替え方は固める(名前はデータの宛先。クラスを消す宣言は記録を全部消す)', () => {
    // wrangler の読み方で読んだ値(vitest.config.ts が渡す)
    const declared = (env as unknown as { TEST_DURABLE_OBJECTS: unknown }).TEST_DURABLE_OBJECTS
    expect(declared).toEqual({
      durable_objects: { bindings: [{ name: 'HOUSEHOLD', class_name: 'HouseholdStore' }], code_update_strategy: { mode: 'immediate' } },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['HouseholdStore'] }],
    })
  })
})

describe('DO のストレージに層の文を流す(tx のハンドルの run。基盤 §9.2 の R5)', () => {
  it('R5 ハンドルの run は書く文の行の数と INSERT の id を返し、読む文を schema に通す。途中の文が投げたら tx ごと全部を戻して同じ誤りで投げる', async () => {
    const { transactOk } = await import('../worker/db/run')
    const { insertItemCategory, itemCategoryIds } = await import('../worker/db/item_categories')
    await putImport('family-62', blank('family'))
    await stub('family-62').exportNow()
    const out = await runInDurableObject(stub('family-62'), (_i, state) => {
      const db = { kind: 'store', store: state.storage } as const
      const before = transactOk(db, (t) => t.all(itemCategoryIds())).length
      const [ins, ids] = transactOk(db, (t) => t.run(insertItemCategory('テスト', 'variable', false), itemCategoryIds()))
      let error = ''
      try {
        transactOk(db, (t) => t.run(insertItemCategory('戻る', 'variable', false), insertItemCategory('テスト', 'variable', false)))
      } catch (e) {
        error = String(e)
      }
      const after = transactOk(db, (t) => t.all(itemCategoryIds())).length
      return { before, ins, idsLength: ids.length, error, after }
    })
    expect(out.ins.changes).toBe(1)
    expect(out.ins.lastRowId).toBeGreaterThan(0)
    expect(out.idsLength).toBe(out.before + 1)
    expect(out.error).toContain('UNIQUE')
    expect(out.after).toBe(out.before + 1) // 戻る の行も戻った
  })
})
