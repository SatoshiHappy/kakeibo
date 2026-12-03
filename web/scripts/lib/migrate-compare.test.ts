// 移行の前後の比べ(scripts/lib/migrate-compare.mjs と、確かめの一覧 scripts/migrate.checks.mjs)を合成の写し(scripts/fixtures。家族の記録を使わない)で確かめる。
// 正しい移行は通り、作り直しの定義・JSON の書き換え・行を壊した移行は落ちることを確かめる(一覧が誤りを見逃さないか)
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { assert, describe, expect, it } from 'vitest'
import * as list from '../migrate.checks.mjs'
import type { MigrationFile } from '../../worker/db/migration-files'
import * as ls from './local-store'
import { compareMigration } from './migrate-compare.mjs'

const NOW = '2026-12-03T00:00:00.000Z'
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url).pathname, 'utf8')

/** 合成の写しを開き、対象の移行の前まで当てる(在庫の欄を持つ JSON を足せるように) */
async function openBefore(): Promise<{ db: DatabaseSync; rest: MigrationFile[] }> {
  const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
  const pending = ls.pendingMigrations(snap.head.migrations)
  const db = await ls.openSnapshot(snap, NOW)
  const at = pending.findIndex((m) => m.name === list.MIGRATIONS[0])
  ls.applyMigrations(db, pending.slice(0, at), NOW)
  // AI の読みの商品に在庫の 2 つを持つレシート(本番の形)
  db.prepare('UPDATE receipts SET ai_result = ? WHERE id = 3').run(
    JSON.stringify({ storeName: '店', items: [{ name: '洗剤', baseAmount: 300, stockItemId: 1, stockQuantity: 2 }, { name: '牛乳', baseAmount: 200, stockItemId: null, stockQuantity: null }] }),
  )
  return { db, rest: pending.slice(at) }
}

const withMigration = (rest: MigrationFile[], edit: (sql: string) => string) => rest.map((m) => (m.name === list.MIGRATIONS[0] ? { ...m, sql: edit(m.sql) } : m))

describe('移行の前後の比べ(check:migrate)', () => {
  it('前の残りの移行を先に当て、正しい移行は全部の確かめを通る。JSON の在庫の 2 つは外れ、ほかの欄と並びは残る', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const result = compareMigration(ls, db, ls.pendingMigrations(snap.head.migrations), NOW, list)
    expect(result).toMatchObject({ problems: [] })
    assert('lines' in result)
    expect(result.lines[0]).toContain('0010_ids_not_reused_create')
    db.close()

    const before = await openBefore()
    expect(compareMigration(ls, before.db, before.rest, NOW, list)).toMatchObject({ problems: [] })
    const ai = before.db.prepare('SELECT ai_result FROM receipts WHERE id = 3').get()
    assert(typeof ai?.ai_result === 'string')
    expect(JSON.parse(ai.ai_result)).toEqual({ storeName: '店', items: [{ name: '洗剤', baseAmount: 300 }, { name: '牛乳', baseAmount: 200 }] })
    before.db.close()
  })

  it.each([
    ['商品の外部キーの ON DELETE CASCADE を落とす', (s: string) => s.replace('REFERENCES entries(id, kind) ON DELETE CASCADE', 'REFERENCES entries(id, kind)'), 'items の定義'],
    ['税率の CHECK を落とす', (s: string) => s.replace('CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10))', ''), 'items の定義'],
    ['索引を降順にする', (s: string) => s.replace('ON items(category_id)', 'ON items(category_id DESC)'), 'items の定義'],
    ['複合の外部キーを列ごとに割る', (s: string) => s.replace(',\n  FOREIGN KEY (entry_id, entry_kind) REFERENCES entries(id, kind) ON DELETE CASCADE', '').replace('entry_id INTEGER NOT NULL,', 'entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,'), 'items の定義'],
    ['JSON からほかの欄も外す', (s: string) => s.replaceAll("'$.stockItemId', '$.stockQuantity'", "'$.stockItemId', '$.stockQuantity', '$.name'"), 'receipts(ai_result'],
    ['商品の額を写し間違える', (s: string) => s.replace('base_amount, amount FROM items', 'base_amount, base_amount FROM items'), 'items(残す列)'],
  ])('壊した移行は落ちる: %s', async (_, edit, name) => {
    const { db, rest } = await openBefore()
    const result = compareMigration(ls, db, withMigration(rest, edit), NOW, list)
    assert('problems' in result)
    expect(result.problems.some((p) => p.startsWith(name))).toBe(true)
    db.close()
  })

  it('一覧に無い後の移行が残る写しは、何も当てずに止める(確かめない移行を通さない)。一覧に足せば一緒に当てて確かめる', async () => {
    const { db, rest } = await openBefore()
    const later = { name: '9999_later', sql: 'CREATE TABLE later_table (id INTEGER PRIMARY KEY) STRICT;' }
    const migrated = () => db.prepare('SELECT name FROM _kakeibo_migrations ORDER BY name').all().map((r) => String(r.name))
    const names = migrated()
    expect(compareMigration(ls, db, [...rest, later], NOW, list)).toEqual({ stopped: expect.stringContaining('一覧が確かめない後の移行が残る: 9999_later') })
    expect(migrated()).toEqual(names)
    const both = { ...list, MIGRATIONS: [...list.MIGRATIONS, later.name] }
    const result = compareMigration(ls, db, [...rest, later], NOW, both)
    assert('lines' in result)
    expect(result.lines).toContain(`比べた移行: ${list.MIGRATIONS[0]}, 9999_later`)
    expect(result.problems).toEqual([expect.stringMatching(/^定義:/)])
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'later_table'").all()).toHaveLength(1)
    db.close()
  })

  it('一覧の移行が残りの移行の中で続いていない・無い・一覧が空なら、前の残りの移行も当てずに止める', async () => {
    const snap = await ls.d1CopySnapshot(fixture('ledger-before-0010.sql'), 'family', NOW)
    const db = await ls.openSnapshot(snap, NOW)
    const pending = ls.pendingMigrations(snap.head.migrations)
    const migrated = () => db.prepare('SELECT name FROM _kakeibo_migrations ORDER BY name').all().map((r) => String(r.name))
    const names = migrated()
    const extra = { name: '9999_later', sql: 'CREATE TABLE later_table (id INTEGER PRIMARY KEY) STRICT;' }
    const [first] = list.MIGRATIONS
    assert(first)
    const at = pending.findIndex((m) => m.name === first)
    const gap = [...pending.slice(0, at), extra, ...pending.slice(at)]
    expect(compareMigration(ls, db, gap, NOW, { ...list, MIGRATIONS: [first, extra.name] })).toEqual({ stopped: expect.stringContaining('続いていない') })
    expect(compareMigration(ls, db, pending, NOW, { ...list, MIGRATIONS: [...list.MIGRATIONS, '9999_missing'] })).toEqual({ stopped: expect.stringContaining('9999_missing が写しの残りの移行に無い') })
    expect(compareMigration(ls, db, pending, NOW, { ...list, MIGRATIONS: [] })).toEqual({ stopped: expect.stringContaining('空') })
    expect(compareMigration(ls, db, [...pending, extra], NOW, list)).toEqual({ stopped: expect.stringContaining('一覧が確かめない後の移行が残る') })
    expect(migrated()).toEqual(names)
    db.close()
  })

  it('対象の移行を当て済みの写しは比べずに止める(一覧を書き直す合図)', async () => {
    const { db, rest } = await openBefore()
    ls.applyMigrations(db, rest, NOW)
    const applied = () => db.prepare('SELECT name FROM _kakeibo_migrations ORDER BY name').all().map((r) => String(r.name))
    const definitions = () => db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()
    const [names, defs] = [applied(), definitions()]
    expect(compareMigration(ls, db, ls.pendingMigrations(names), NOW, list)).toHaveProperty('stopped')
    expect(applied()).toEqual(names)
    expect(definitions()).toEqual(defs)
    db.close()
  })
})
