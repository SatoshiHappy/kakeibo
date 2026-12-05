// 移行の前後の比べ(scripts/lib/migrate-compare.ts と、確かめの一覧 scripts/lib/migrate-checks.ts)を合成の写し(scripts/fixtures。家族の記録を使わない)で確かめる。
// 正しい移行は通り、作り直しの定義・JSON の書き換え・行を壊した移行は落ちることを確かめる(一覧が誤りを見逃さないか)
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { assert, describe, expect, it } from 'vitest'
import type { MigrationFile } from '../../worker/db/migration-files'
import { appliedMigrations } from '../../worker/db/store'
import * as ls from './local-store'
import * as list from './migrate-checks'
import { compareMigration } from './migrate-compare'

const NOW = '2026-12-03T00:00:00.000Z'
/** 写しに当て済みの移行(DO と同じ器の読み) */
const migrated = (db: DatabaseSync) => ls.inTx(db, appliedMigrations)
/** 一覧に無い後の移行の見本 */
const LATER = { name: '9999_later', sql: 'CREATE TABLE later_table (id INTEGER PRIMARY KEY) STRICT;' }
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url).pathname, 'utf8')

/** 合成の写しを開き、対象の移行の前まで当てる(作成時の通知と宛先を持つ ToDo と、消した ToDo = 番号の続きが行の最大より大きい、を足す) */
async function openBefore(): Promise<{ db: DatabaseSync; rest: MigrationFile[] }> {
  const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
  const pending = ls.pendingMigrations(snap.head.migrations)
  const db = await ls.openSnapshot(snap, NOW)
  const at = pending.findIndex((m) => m.name === list.MIGRATIONS[0])
  ls.applyMigrations(db, pending.slice(0, at), NOW)
  const add = db.prepare(
    `INSERT INTO todos (title, category, due_on, priority, created_at, created_by, updated_at, done_at, done_by, notify_at, notified_at, memo)
     VALUES (?, 'shop', ?, ?, ?, (SELECT min(id) FROM users), ?, ?, (CASE WHEN ? IS NULL THEN NULL ELSE (SELECT min(id) FROM users) END), ?, ?, ?)`,
  )
  const UPDATED = '2026-12-04T00:00:00.000Z'
  add.run('牛乳', null, 1, NOW, UPDATED, null, null, NOW, NOW, null)
  add.run('洗剤', '2026-12-10', 0, NOW, UPDATED, UPDATED, UPDATED, '2030-01-01T00:00:00Z', null, '詰め替え')
  add.run('消す', null, 0, NOW, NOW, null, null, null, null, null)
  db.prepare("DELETE FROM todos WHERE title = '消す'").run()
  db.prepare('INSERT INTO todo_recipients (todo_id, user_id) SELECT t.id, u.id FROM todos t, users u WHERE t.notify_at IS NOT NULL').run()
  return { db, rest: pending.slice(at) }
}

const withMigration = (rest: MigrationFile[], edit: (sql: string) => string) => rest.map((m) => (m.name === list.MIGRATIONS[0] ? { ...m, sql: edit(m.sql) } : m))

describe('移行の前後の比べ(check:migrate)', () => {
  it('前の残りの移行を先に当て、正しい移行は全部の確かめを通る。作成時の通知の 2 列と宛先の行は消え、番号の続きは残る', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const result = compareMigration(db, ls.pendingMigrations(snap.head.migrations), NOW, list)
    expect(result).toMatchObject({ problems: [] })
    assert('lines' in result)
    expect(result.lines[0]).toContain('0010_ids_not_reused_create')
    db.close()

    const before = await openBefore()
    const seq = before.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'todos'").get()
    const users = Number(before.db.prepare('SELECT count(*) AS n FROM users').get()?.n)
    expect(before.db.prepare('SELECT count(*) AS n FROM todo_recipients').get()?.n).toBeGreaterThan(0)
    const done = compareMigration(before.db, before.rest, NOW, list)
    expect(done).toMatchObject({ problems: [] })
    assert('lines' in done)
    expect(done.lines).toContain(`消した記録: 作成時の通知 2 件・宛先 ${2 * users} 行`)
    expect(before.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'todos'").get()).toEqual(seq)
    expect(before.db.prepare('SELECT title, memo FROM todos ORDER BY id').all()).toEqual([
      { title: '牛乳', memo: null },
      { title: '洗剤', memo: '詰め替え' },
    ])
    before.db.close()
  })

  it.each([
    ['やることの長さの CHECK を落とす', (s: string) => s.replace(' CHECK (length(title) BETWEEN 1 AND 100)', ''), 'todos の定義'],
    ['完了の時刻と人の CHECK を落とす', (s: string) => s.replace(',\n  CHECK ((done_at IS NULL) = (done_by IS NULL))', ''), 'todos の定義'],
    ['完了の索引を作り忘れる', (s: string) => s.replace('CREATE INDEX todos_done ON todos (done_at);', ''), 'todos の定義'],
    ['宛先の ON DELETE CASCADE を落とす', (s: string) => s.replace('REFERENCES todos(id) ON DELETE CASCADE', 'REFERENCES todos(id)'), 'todo_recipients の定義'],
    ['番号の続きを写し忘れる', (s: string) => s.replace(/UPDATE sqlite_sequence SET seq = max[^;]*;/, ''), 'sqlite_sequence'],
    ['更新の時刻を写し間違える', (s: string) => s.replace('created_by, updated_at, done_at, done_by, memo FROM todos', 'created_by, created_at, done_at, done_by, memo FROM todos'), 'todos(残す列)'],
  ])('壊した移行は落ちる: %s', async (_, edit, name) => {
    const { db, rest } = await openBefore()
    const result = compareMigration(db, withMigration(rest, edit), NOW, list)
    assert('problems' in result)
    expect(result.problems.some((p) => p.startsWith(name))).toBe(true)
    db.close()
  })

  it('壊した移行は落ちる: 一度も足していない世帯に番号の続きの行を作る', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const broken = withMigration(ls.pendingMigrations(snap.head.migrations), (s) => s.replace(/DELETE FROM sqlite_sequence[^;]*;/, ''))
    const result = compareMigration(db, broken, NOW, list)
    assert('problems' in result)
    expect(result.problems.some((p) => p.startsWith('sqlite_sequence'))).toBe(true)
    db.close()
  })

  it('一覧に無い後の移行が残る写しは、何も当てずに止める(確かめない移行を通さない)。一覧に足せば一緒に当てて確かめる', async () => {
    const { db, rest } = await openBefore()
    const later = LATER
    const names = migrated(db)
    expect(compareMigration(db, [...rest, later], NOW, list)).toEqual({ stopped: expect.stringContaining('一覧が確かめない後の移行が残る: 9999_later') })
    expect(migrated(db)).toEqual(names)
    const both = { ...list, MIGRATIONS: [...list.MIGRATIONS, later.name] }
    const result = compareMigration(db, [...rest, later], NOW, both)
    assert('lines' in result)
    expect(result.lines).toContain(`比べた移行: ${[...list.MIGRATIONS, '9999_later'].join(', ')}`)
    expect(result.problems).toEqual([expect.stringMatching(/^定義:/)])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'later_table'").all()).toHaveLength(1)
    db.close()
  })

  it('一覧の移行が残りの移行の中で続いていない・無い・一覧が空なら、前の残りの移行も当てずに止める', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const pending = ls.pendingMigrations(snap.head.migrations)
    const names = migrated(db)
    const extra = LATER
    const [first] = list.MIGRATIONS
    assert(first)
    const at = pending.findIndex((m) => m.name === first)
    const gap = [...pending.slice(0, at), extra, ...pending.slice(at)]
    expect(compareMigration(db, gap, NOW, { ...list, MIGRATIONS: [first, extra.name] })).toEqual({ stopped: expect.stringContaining('続いていない') })
    expect(compareMigration(db, pending, NOW, { ...list, MIGRATIONS: [...list.MIGRATIONS, '9999_missing'] })).toEqual({ stopped: expect.stringContaining('9999_missing が写しの残りの移行に無い') })
    expect(compareMigration(db, pending, NOW, { ...list, MIGRATIONS: [] })).toEqual({ stopped: expect.stringContaining('空') })
    expect(compareMigration(db, [...pending, extra], NOW, list)).toEqual({ stopped: expect.stringContaining('一覧が確かめない後の移行が残る') })
    expect(migrated(db)).toEqual(names)
    db.close()
  })

  it('対象の移行を当て済みの写しは比べずに止める(一覧を書き直す合図)', async () => {
    const { db, rest } = await openBefore()
    ls.applyMigrations(db, rest, NOW)
    const definitions = () => db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()
    const [names, defs] = [migrated(db), definitions()]
    expect(compareMigration(db, ls.pendingMigrations(names), NOW, list)).toHaveProperty('stopped')
    expect(migrated(db)).toEqual(names)
    expect(definitions()).toEqual(defs)
    db.close()
  })
})
