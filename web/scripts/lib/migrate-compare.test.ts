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

/** 合成の写しを開き、対象の移行の前まで当てる(写しにある特別費の商品のほか、へそくりからの商品・特別費の止めた固定費入力・振込の記録を 1 つずつ足す) */
async function openBefore(): Promise<{ db: DatabaseSync; rest: MigrationFile[] }> {
  const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
  const pending = ls.pendingMigrations(snap.head.migrations)
  const db = await ls.openSnapshot(snap, NOW)
  const at = pending.findIndex((m) => m.name === list.MIGRATIONS[0])
  ls.applyMigrations(db, pending.slice(0, at), NOW)
  db.prepare(
    `INSERT INTO items (entry_id, position, name, category_id, tax_rate, base_amount, amount)
     SELECT entry_id, (SELECT max(position) + 1 FROM items x WHERE x.entry_id = i.entry_id), 'へそくりで', (SELECT min(id) FROM item_categories WHERE kind = 'savings'), NULL, 500, 500
     FROM items i ORDER BY id LIMIT 1`,
  ).run()
  // 特別費の商品カテゴリの固定費入力(止めたもの = 商品カテゴリをやめる守りに掛からない)
  db.prepare(
    `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at)
     SELECT 'r-ended', 'expense', '旅行の積み立て', (SELECT min(id) FROM item_categories WHERE kind = 'extra'), 1000, 'rakuten_card', 1, '2027-01-01', ?, min(id), ?, ? FROM users`,
  ).run(NOW, NOW, NOW)
  // 振込の記録(自費の和の列を足す前の形)
  db.prepare(
    `INSERT INTO contribution_payments (user_id, month, due, paid, advances_total, extras_total, registered_by, created_at)
     SELECT min(id), '2026-11', 1000, 1000, 0, 300, min(id), ? FROM users`,
  ).run(NOW)
  return { db, rest: pending.slice(at) }
}

const withMigration = (rest: MigrationFile[], edit: (sql: string) => string) => rest.map((m) => (m.name === list.MIGRATIONS[0] ? { ...m, sql: edit(m.sql) } : m))

describe('移行の前後の比べ(check:migrate)', () => {
  it('前の残りの移行を先に当て、正しい移行は全部の確かめを通る。特別費・へそくりからの商品は負担へ移り、その商品カテゴリは変動費に(へそくりからはやめたものに)なる', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const result = compareMigration(db, ls.pendingMigrations(snap.head.migrations), NOW, list)
    expect(result).toMatchObject({ problems: [] })
    assert('lines' in result)
    expect(result.lines[0]).toContain('0010_ids_not_reused_create')
    db.close()

    const before = await openBefore()
    const done = compareMigration(before.db, before.rest, NOW, list)
    expect(done).toMatchObject({ problems: [] })
    assert('lines' in done)
    expect(done.lines).toContain('負担 extra の商品\t1')
    expect(done.lines).toContain('負担 savings の商品\t1')
    expect(before.db.prepare("SELECT burden FROM items WHERE name = 'へそくりで'").get()).toEqual({ burden: 'savings' })
    expect(before.db.prepare("SELECT count(*) AS n FROM item_categories WHERE kind IN ('extra', 'savings')").get()).toEqual({ n: 0 })
    before.db.close()
  })

  it.each([
    ['特別費の商品を移し忘れる', (s: string) => s.replace(/UPDATE items SET burden = 'extra'[^;]*;/, ''), '負担が前の商品カテゴリの種類と違う商品'],
    ['商品カテゴリの種類を変動費にし忘れる', (s: string) => s.replace(/UPDATE item_categories SET kind = 'variable'[^;]*;/, ''), '種類・やめた時刻が期待と違う商品カテゴリ'],
    ['へそくりからの商品カテゴリをやめたものにし忘れる', (s: string) => s.replace(/UPDATE item_categories SET retired_at[^;]*;/, ''), '種類・やめた時刻が期待と違う商品カテゴリ'],
    ['固定費入力の負担を移し忘れる', (s: string) => s.replace(/UPDATE recurring_entries SET burden = 'extra'[^;]*;/, ''), '負担が前の商品カテゴリの種類と違う固定費入力'],
    ['固定費入力のトリガーを落とす', (s: string) => `${s}\nDROP TRIGGER recurring_category_not_retired;`, '定義'],
    ['自費の種類を足し忘れる', (s: string) => s.replace(/INSERT INTO item_category_kinds[^;]*;/, ''), 'item_category_kinds の行'],
    ['前からある列を書き換える', (s: string) => `${s}\nUPDATE items SET name = NULL;`, 'items(前からある列)'],
    ['振込の記録の自費の和の既定を 0 でなくする', (s: string) => s.replace('personal_total INTEGER NOT NULL DEFAULT 0', 'personal_total INTEGER NOT NULL DEFAULT 1'), 'contribution_payments の自費の和が 0 でない記録'],
    ['商品カテゴリの名前を書き換える', (s: string) => `${s}\nUPDATE item_categories SET name = name || '!';`, 'item_categories(書き換えない列)'],
  ])('壊した移行は落ちる: %s', async (_, edit, name) => {
    const { db, rest } = await openBefore()
    const result = compareMigration(db, withMigration(rest, edit), NOW, list)
    assert('problems' in result)
    expect(result.problems.some((p) => p.startsWith(name))).toBe(true)
    db.close()
  })

  it('特別費・へそくりからの商品カテゴリの固定費入力は、負担がその値になる(移行の後も前と同じ行き先で作る)。へそくりからの商品カテゴリを使っていても移行は止まらず、その商品カテゴリはやめない', async () => {
    const { db, rest } = await openBefore()
    const add = db.prepare(
      `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, day_of_month, next_on, created_by, created_at, updated_at)
       SELECT ?, 'expense', '年払い', (SELECT min(id) FROM item_categories WHERE kind = ?), 1000, 'rakuten_card', 1, '2027-01-01', min(id), ?, ? FROM users`,
    )
    add.run('r-extra', 'extra', NOW, NOW)
    add.run('r-savings', 'savings', NOW, NOW)
    const result = compareMigration(db, rest, NOW, list)
    expect(result).toMatchObject({ problems: [] })
    assert('lines' in result)
    expect(result.lines).toContain('負担 extra の固定費入力\t2')
    expect(result.lines).toContain('負担 savings の固定費入力\t1')
    expect(db.prepare("SELECT c.retired_at FROM item_categories c JOIN recurring_entries r ON r.category_id = c.id WHERE r.client_request_id = 'r-savings'").get()).toEqual({ retired_at: null })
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
