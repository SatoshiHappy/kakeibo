// 設計書 §1 の制約が世帯の DO の SQLite で期待どおり働くことを確かめる(§1.1 の最後の項・§1.6・§1.9・§1.13・表 AS)。
import { beforeAll, describe, expect, it } from 'vitest'
import { rowKeyOf } from '../worker/domain/statement-csv'
import { TODO_CATEGORIES } from '../shared/todos'
import { addUser } from './db'
import { storeD1 } from './store-db'

const db = storeD1('family')
const now = '2026-11-15T00:00:00Z'
let userId: number
let seq = 0
/** 表 AS の確かめに使う資産 2 つ(資産の口はまだ無いので表に直接入れる) */
let assetA: number
let assetB: number

beforeAll(async () => {
  await addUser('schema@example.com')
  userId = (await db.prepare("SELECT id FROM users WHERE email = 'schema@example.com'").first<{ id: number }>())!.id
  const asset = async (name: string) =>
    // 名義の無い財布は家計の口座 1 つだけ(assets_household_account)なので、制約を見る資産は貯蓄の種類にする
    (await db.prepare("INSERT INTO assets (name, kind, sort_order, created_at) VALUES (?, 'savings', 1, ?)").bind(name, now).run()).meta.last_row_id
  assetA = await asset('schema-wallet-a')
  assetB = await asset('schema-wallet-b')
})

type EntryOpts = {
  kind?: string
  origin?: string
  occurredOn?: string
  feeRowId?: number | null
  from?: number | null
  to?: number | null
  amount?: number | null
  storeName?: string | null
  paymentMethod?: string | null
  registeredBy?: number | null
}

/** 入出金を 1 件入れる(既定は人の支出)。id を返す */
async function insertEntry(o: EntryOpts = {}) {
  seq += 1
  const kind = o.kind ?? 'expense'
  const res = await db
    .prepare(
      `INSERT INTO entries (kind, origin, client_request_id, fee_row_id, occurred_on, from_asset_id, to_asset_id, amount, store_name, payment_method, registered_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      kind,
      o.origin ?? 'person',
      `req-${seq}`,
      o.feeRowId ?? null,
      o.occurredOn ?? '2026-11-01',
      o.from ?? null,
      o.to ?? null,
      o.amount === undefined ? (kind === 'expense' ? null : 1000) : o.amount,
      o.storeName === undefined ? (kind === 'expense' ? '' : null) : o.storeName,
      o.paymentMethod === undefined ? (kind === 'expense' ? 'cash' : null) : o.paymentMethod,
      o.registeredBy === undefined ? userId : o.registeredBy,
      now,
      now,
    )
    .run()
  return res.meta.last_row_id
}

async function insertImport(source = 'rakuten_card') {
  seq += 1
  const res = await db
    .prepare(
      `INSERT INTO statement_imports (client_request_id, source, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
       VALUES (?, ?, '2026-11', ?, ?, 0, 0, 0, 0)`,
    )
    .bind(`imp-${seq}`, source, userId, now)
    .run()
  return res.meta.last_row_id
}

async function insertRow(importId: number, opts: { amount?: number | null; entryId?: number | null; entryOrigin?: string | null; rowKey?: string; source?: string; direction?: string } = {}) {
  const res = await db
    .prepare(
      `INSERT INTO statement_rows (import_id, source, row_key, occurred_on, description, direction, amount, fee, billing_month, card_user, payment_type, entry_id, entry_origin)
       VALUES (?, ?, ?, '2026-10-11', 'shop', ?, ?, 0, '2026-11', '本人', '1回払い', ?, ?)`,
    )
    .bind(
      importId,
      opts.source ?? 'rakuten_card',
      opts.rowKey ?? `key-${++seq}`,
      opts.direction ?? 'out',
      opts.amount === undefined ? 100 : opts.amount,
      opts.entryId ?? null,
      opts.entryOrigin ?? null,
    )
    .run()
  return res.meta.last_row_id
}

describe('STRICT の表', () => {
  it('INTEGER の列に文字は入らない', async () => {
    await expect(
      db.prepare("INSERT INTO item_categories (name, sort_order, kind) VALUES ('x-strict', 'abc', 'variable')").run(),
    ).rejects.toThrow(/cannot store TEXT value in INTEGER column/)
  })
})

describe('日付・月の CHECK', () => {
  it('正しい日付は入る', async () => {
    await expect(insertEntry({ occurredOn: '2026-02-28' })).resolves.toBeGreaterThan(0)
  })
  it.each(['2026-02-30', '2026-13-01', '2026/11/01', 'abc', '2026-1-1'])('読めない日付 %s は入らない', async (d) => {
    await expect(insertEntry({ occurredOn: d })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('読めない月は入らない', async () => {
    await expect(
      db.prepare("INSERT INTO budgets (category_id, from_month, amount) VALUES (1, '2026-13', 100)").run(),
    ).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('利用者のメール', () => {
  it('大文字を含むメールは入らない', async () => {
    await expect(addUser('Upper@example.com')).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('参照の表の外部キー', () => {
  it('知らない決済方法は入らない', async () => {
    await expect(insertEntry({ paymentMethod: 'bitcoin' })).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
  it('知らない入出金の種類・資産の種類・取り込み先は入らない', async () => {
    await expect(insertEntry({ kind: 'loan' })).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await expect(db.prepare("INSERT INTO assets (name, kind, sort_order, created_at) VALUES ('x-kind', 'crypto', 1, ?)").bind(now).run()).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await expect(insertImport('unknown_bank')).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
})

describe('入出金の種類ごとの列(§1.6)', () => {
  it('支出は額を持たない(額は商品の和)・収入と資金移動は額が要る', async () => {
    await expect(insertEntry({ kind: 'expense', amount: 100 })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'income', amount: null })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'transfer', from: assetA, amount: null })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('資金移動の額は正(0 と負は入らない。向きは資産の 2 列が持つ)・収入の額の符号は縛らない', async () => {
    await expect(insertEntry({ kind: 'transfer', from: assetA, amount: 1 })).resolves.toBeGreaterThan(0)
    await expect(insertEntry({ kind: 'transfer', from: assetA, amount: 0 })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'transfer', from: assetA, amount: -1 })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'income', amount: -1 })).resolves.toBeGreaterThan(0)
  })
  it('支出は店の名前(空文字は可)と決済方法が要る・収入はどちらも無くてよい', async () => {
    await expect(insertEntry({ storeName: null })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ paymentMethod: null })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'income' })).resolves.toBeGreaterThan(0)
  })
  it('人の支出は登録者が要り、未登録の支出・手数料の支出は登録者を持たない(用語集「未登録 = 登録者がいない」)', async () => {
    await expect(insertEntry({ origin: 'statement_purchase', registeredBy: null })).resolves.toBeGreaterThan(0)
    await expect(insertEntry({ origin: 'person', registeredBy: null })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ origin: 'statement_purchase', registeredBy: userId })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('商品は支出だけが持つ(収入に商品を付けると複合の外部キーで断る)', async () => {
    const income = await insertEntry({ kind: 'income' })
    await expect(
      db.prepare("INSERT INTO items (entry_id, position, name, category_id, base_amount, amount) VALUES (?, 1, 'x', 1, 100, 100)").bind(income).run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await expect(
      db.prepare("INSERT INTO items (entry_id, entry_kind, position, name, category_id, base_amount, amount) VALUES (?, 'income', 1, 'x', 1, 100, 100)").bind(income).run(),
    ).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('表 AS 入出金の種類と資産の空・有', () => {
  it('AS の 1 行: 支出・出る資産 空・入る資産 空は書ける', async () => {
    await expect(insertEntry({ kind: 'expense' })).resolves.toBeGreaterThan(0)
  })
  it('AS の 2 行: 支出・出る資産 有・入る資産 空は書ける', async () => {
    await expect(insertEntry({ kind: 'expense', from: assetA })).resolves.toBeGreaterThan(0)
  })
  it('AS の 3 行: 支出・入る資産 有は断る(出る資産は空・有の両方)', async () => {
    await expect(insertEntry({ kind: 'expense', to: assetA })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'expense', from: assetA, to: assetB })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('AS の 4 行: 収入・出る資産 空・入る資産 空は書ける', async () => {
    await expect(insertEntry({ kind: 'income' })).resolves.toBeGreaterThan(0)
  })
  it('AS の 5 行: 収入・出る資産 空・入る資産 有は書ける', async () => {
    await expect(insertEntry({ kind: 'income', to: assetA })).resolves.toBeGreaterThan(0)
  })
  it('AS の 6 行: 収入・出る資産 有は断る(入る資産は空・有の両方)', async () => {
    await expect(insertEntry({ kind: 'income', from: assetA })).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertEntry({ kind: 'income', from: assetA, to: assetB })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('AS の 7 行: 資金移動・出る資産 空・入る資産 空は断る', async () => {
    await expect(insertEntry({ kind: 'transfer' })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('AS の 8 行: 資金移動・出る資産 有・入る資産 空は書ける', async () => {
    await expect(insertEntry({ kind: 'transfer', from: assetA })).resolves.toBeGreaterThan(0)
  })
  it('AS の 9 行: 資金移動・出る資産 空・入る資産 有は書ける', async () => {
    await expect(insertEntry({ kind: 'transfer', to: assetA })).resolves.toBeGreaterThan(0)
  })
  it('AS の 10 行: 資金移動・違う資産どうしは書ける', async () => {
    await expect(insertEntry({ kind: 'transfer', from: assetA, to: assetB })).resolves.toBeGreaterThan(0)
  })
  it('AS の 11 行: 資金移動・同じ資産どうしは断る', async () => {
    await expect(insertEntry({ kind: 'transfer', from: assetA, to: assetA })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('無い資産は指せない(外部キー)', async () => {
    await expect(insertEntry({ kind: 'expense', from: 999999 })).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
})

describe('手数料の支出と元の明細データ', () => {
  it('手数料の支出は元の明細データがあり登録者が無ければ入り、登録者があると断る', async () => {
    const row = await insertRow(await insertImport())
    await expect(insertEntry({ origin: 'statement_fee', feeRowId: row, registeredBy: null })).resolves.toBeGreaterThan(0)
    const row2 = await insertRow(await insertImport())
    await expect(insertEntry({ origin: 'statement_fee', feeRowId: row2, registeredBy: userId })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('statement_fee なのに元の明細データが無い支出は入らない', async () => {
    await expect(insertEntry({ origin: 'statement_fee', registeredBy: null })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('person なのに元の明細データがある支出は入らない', async () => {
    const row = await insertRow(await insertImport())
    await expect(insertEntry({ origin: 'person', feeRowId: row })).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('明細の取り込み(statement_imports)', () => {
  it('取り込んだ人の無い取り込みは入る(人でない取り込み)', async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO statement_imports (client_request_id, source, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
           VALUES (?, 'rakuten_card', NULL, NULL, ?, 0, 0, 0, 0)`,
        )
        .bind(`imp-${++seq}`, now)
        .run(),
    ).resolves.toBeTruthy()
  })
})

describe('明細データ(statement_rows)', () => {
  it('額の無い行(楽天の -)は額が NULL で入る', async () => {
    await expect(insertRow(await insertImport(), { amount: null })).resolves.toBeGreaterThan(0)
  })
  it('額の無い行は紐づけられない', async () => {
    const entry = await insertEntry()
    await expect(insertRow(await insertImport(), { amount: null, entryId: entry, entryOrigin: 'person' })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('同じ取り込み先の同じ行の鍵は 2 度入らない', async () => {
    const imp = await insertImport()
    await insertRow(imp, { rowKey: 'same-key' })
    await expect(insertRow(imp, { rowKey: 'same-key' })).rejects.toThrow(/UNIQUE constraint failed/)
  })
  it('取り込み先の写しが取り込みと食い違うと入らない(複合の外部キー)', async () => {
    await db.prepare("INSERT INTO statement_sources (code) VALUES ('schema_bank') ON CONFLICT DO NOTHING").run()
    await expect(insertRow(await insertImport('rakuten_card'), { source: 'schema_bank' })).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
  it('出金か入金か以外は入らない', async () => {
    await expect(insertRow(await insertImport(), { direction: 'refund' })).rejects.toThrow(/CHECK constraint failed/)
  })
  it('出所の写しが入出金と食い違うと入らない(複合の外部キー)', async () => {
    const entry = await insertEntry({ origin: 'person' })
    await expect(insertRow(await insertImport(), { entryId: entry, entryOrigin: 'statement_purchase' })).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
  it('人の支出には複数の明細データを紐づけられる', async () => {
    const entry = await insertEntry({ origin: 'person' })
    const imp = await insertImport()
    await insertRow(imp, { entryId: entry, entryOrigin: 'person' })
    await expect(insertRow(imp, { entryId: entry, entryOrigin: 'person' })).resolves.toBeGreaterThan(0)
  })
  it('未登録の支出を指す明細データは 1 つまで(部分の一意の索引)', async () => {
    const entry = await insertEntry({ origin: 'statement_purchase', registeredBy: null })
    const imp = await insertImport()
    await insertRow(imp, { entryId: entry, entryOrigin: 'statement_purchase' })
    await expect(insertRow(imp, { entryId: entry, entryOrigin: 'statement_purchase' })).rejects.toThrow(/UNIQUE constraint failed/)
  })
  it('入出金を消すと明細データは紐づいていない状態に戻る(ON DELETE SET NULL)', async () => {
    const entry = await insertEntry({ origin: 'person' })
    const row = await insertRow(await insertImport(), { entryId: entry, entryOrigin: 'person' })
    await db.prepare('DELETE FROM entries WHERE id = ?').bind(entry).run()
    expect(await db.prepare('SELECT entry_id, entry_origin FROM statement_rows WHERE id = ?').bind(row).first()).toEqual({ entry_id: null, entry_origin: null })
  })
  it('移行 0004 と同じ形の json_array(SQLite)が作る楽天カードの行の鍵は、取り込みの変換の鍵(rowKeyOf)と同じ文字(移行そのものは比べるスクリプトが合成の写しで確かめる)', async () => {
    const r = { occurredOn: '2026-10-11', description: 'ＡＢＣ "店" \\ /支店', cardUser: '本人', amountCell: '-1200', ordinal: 2 }
    const sql = await db
      .prepare('SELECT json_array(?, ?, ?, ?, ?, CAST(? AS INTEGER)) AS k') // 移行では ordinal は INTEGER の列(D1 は JS の数を REAL で束ねる)
      .bind('2026-11', r.occurredOn, r.description, r.cardUser, r.amountCell, r.ordinal)
      .first<{ k: string }>()
    expect(sql!.k).toBe(rowKeyOf('2026-11', r))
  })
})

describe('繰り返し入力(recurring_entries)', () => {
  const insertRecurring = (kind: string, itemCategoryId: number | null, paymentMethod: string | null) =>
    db
      .prepare(
        `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, day_of_month, next_on, created_by, created_at, updated_at)
         VALUES (?, ?, '家賃', ?, 100, ?, 1, '2026-12-01', ?, ?, ?)`,
      )
      .bind(`rec-${++seq}`, kind, itemCategoryId, paymentMethod, userId, now, now)
      .run()
  it('支出・資金移動の登録の額は正・収入の登録の額の符号は縛らない', async () => {
    const insertAmount = (kind: string, amount: number) =>
      db
        .prepare(
          `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, day_of_month, next_on, created_by, created_at, updated_at)
           VALUES (?, ?, '家賃', 4, ?, 'bank_transfer', 1, '2026-12-01', ?, ?, ?)`,
        )
        .bind(`rec-${++seq}`, kind, amount, userId, now, now)
        .run()
    await expect(insertAmount('expense', 1)).resolves.toBeTruthy()
    await expect(insertAmount('expense', 0)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertAmount('transfer', 0)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertAmount('income', -1)).resolves.toBeTruthy()
  })
  it('支出の登録は商品カテゴリと決済方法が要る・収入の登録はどちらも無くてよい', async () => {
    await expect(insertRecurring('expense', 4, 'bank_transfer')).resolves.toBeTruthy()
    await expect(insertRecurring('expense', null, 'bank_transfer')).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertRecurring('expense', 4, null)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertRecurring('income', null, null)).resolves.toBeTruthy()
  })
})

describe('規則が指す商品カテゴリ(トリガー)', () => {
  it('未分類はやめられない', async () => {
    await expect(
      db.prepare(`UPDATE item_categories SET retired_at = ? WHERE id = (SELECT category_id FROM system_categories WHERE role = 'uncategorized')`).bind(now).run(),
    ).rejects.toThrow(/system category cannot be retired/)
  })
  it('ふつうの商品カテゴリはやめられる', async () => {
    await expect(db.prepare('UPDATE item_categories SET retired_at = ? WHERE id = 1').bind(now).run()).resolves.toBeTruthy()
    await db.prepare('UPDATE item_categories SET retired_at = NULL WHERE id = 1').run()
  })
  it('system_categories は書き換えられない・消せない', async () => {
    await expect(db.prepare("UPDATE system_categories SET category_id = 1 WHERE role = 'uncategorized'").run()).rejects.toThrow(/system_categories is fixed/)
    await expect(db.prepare("DELETE FROM system_categories WHERE role = 'uncategorized'").run()).rejects.toThrow(/system_categories is fixed/)
  })
  it('規則が指す商品カテゴリは未分類だけ(手数料は置かない)', async () => {
    await expect(db.prepare("INSERT INTO system_categories (role, category_id) VALUES ('fee', 1)").run()).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('初期の商品カテゴリ(要求「商品カテゴリ」)', () => {
  it('20 個。種類は 変動費・固定費(家賃・通信)・特別費(旅行〜臨時その他)・へそくりから(2026-11-21 に足した)。手数料・臨時支出は無い', async () => {
    const { results } = await db.prepare('SELECT name, kind FROM item_categories ORDER BY sort_order').all<{ name: string; kind: string }>()
    expect(results).toHaveLength(20)
    const by = (k: string) => results.filter((r) => r.kind === k).map((r) => r.name)
    expect(by('fixed')).toEqual(['家賃', '通信'])
    expect(by('extra')).toEqual(['旅行', '引っ越し', '結婚', '家電', '臨時その他'])
    expect(by('variable')).toHaveLength(12)
    expect(by('savings')).toEqual(['貯蓄から'])
    expect(results.map((r) => r.name)).not.toContain('手数料')
    expect(results.map((r) => r.name)).not.toContain('臨時支出')
  })
  it('種類は参照の表の値だけ(外部キー)', async () => {
    await expect(db.prepare("UPDATE item_categories SET kind = 'monthly' WHERE id = 1").run()).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
})

// §1.14〜§1.16 在庫と通知の宛先
async function insertStockItem(name: string, notifyDays = 7) {
  const res = await db
    .prepare('INSERT INTO stock_items (name, notify_days, created_by, created_at) VALUES (?, ?, ?, ?)')
    .bind(name, notifyDays, userId, now)
    .run()
  return res.meta.last_row_id
}

describe('在庫の品物(stock_items)', () => {
  it('知らせる日数は 0〜365(境の両側)', async () => {
    await expect(insertStockItem('notify-0', 0)).resolves.toBeGreaterThan(0)
    await expect(insertStockItem('notify-365', 365)).resolves.toBeGreaterThan(0)
    await expect(insertStockItem('notify-neg', -1)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertStockItem('notify-366', 366)).rejects.toThrow(/CHECK constraint failed/)
  })
  it('名前は空にできず、重ならない', async () => {
    await expect(insertStockItem('  ')).rejects.toThrow(/CHECK constraint failed/)
    await insertStockItem('dup-item')
    await expect(insertStockItem('dup-item')).rejects.toThrow(/UNIQUE constraint failed/)
  })
})

describe('商品の品物と個数', () => {
  const insertItem = async (stockItemId: number | null, quantity: number | null) => {
    const expenseId = await insertEntry()
    return db
      .prepare(
        `INSERT INTO items (entry_id, position, name, category_id, base_amount, amount, stock_item_id, stock_quantity)
         VALUES (?, 1, 'x', 1, 100, 100, ?, ?)`,
      )
      .bind(expenseId, stockItemId, quantity)
      .run()
  }
  it('品物と個数(1 以上)の組は入る。どちらも無しも入る', async () => {
    const s = await insertStockItem('item-ok')
    await expect(insertItem(s, 1)).resolves.toBeTruthy()
    await expect(insertItem(null, null)).resolves.toBeTruthy()
  })
  it('片方だけは入らない', async () => {
    const s = await insertStockItem('item-half')
    await expect(insertItem(s, null)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertItem(null, 1)).rejects.toThrow(/CHECK constraint failed/)
  })
  it('個数 0 は入らない(返品は減らさない)', async () => {
    const s = await insertStockItem('item-zero')
    await expect(insertItem(s, 0)).rejects.toThrow(/CHECK constraint failed/)
  })
  it('無い品物は指せない', async () => {
    await expect(insertItem(999999, 1)).rejects.toThrow(/FOREIGN KEY constraint failed/)
  })
  it('支出を消すと商品ごと消え、数に入らなくなる(CASCADE)', async () => {
    const s = await insertStockItem('item-cascade')
    const expenseId = await insertEntry()
    await db
      .prepare(`INSERT INTO items (entry_id, position, name, category_id, base_amount, amount, stock_item_id, stock_quantity) VALUES (?, 1, 'x', 1, 100, 100, ?, 2)`)
      .bind(expenseId, s)
      .run()
    await db.prepare('DELETE FROM entries WHERE id = ?').bind(expenseId).run()
    const left = await db.prepare('SELECT count(*) AS n FROM items WHERE stock_item_id = ?').bind(s).first<{ n: number }>()
    expect(left!.n).toBe(0)
  })
})

describe('在庫の動き(stock_moves)', () => {
  const insertMove = async (kind: string, delta: number, counted: number | null) => {
    const s = await insertStockItem(`move-${++seq}`)
    return db
      .prepare('INSERT INTO stock_moves (stock_item_id, kind, delta, counted, moved_by, moved_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(s, kind, delta, counted, userId, now)
      .run()
  }
  it('使った = delta −1・counted なし', async () => {
    await expect(insertMove('use', -1, null)).resolves.toBeTruthy()
    await expect(insertMove('use', -2, null)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertMove('use', -1, 3)).rejects.toThrow(/CHECK constraint failed/)
  })
  it('入れ直し = counted が 0 以上(delta は差なのでどの値も可)', async () => {
    await expect(insertMove('count', -5, 0)).resolves.toBeTruthy()
    await expect(insertMove('count', 3, 3)).resolves.toBeTruthy()
    await expect(insertMove('count', 0, null)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insertMove('count', -1, -1)).rejects.toThrow(/CHECK constraint failed/)
  })
  it('種類は使った・入れ直しだけ(買った分は商品が持つ)', async () => {
    await expect(insertMove('buy', 1, null)).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('通知の宛先(push_subscriptions)', () => {
  const insertSub = (endpoint: string) =>
    db
      .prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(userId, endpoint, 'p', 'a', now, now)
      .run()
  it('https の送り先だけ・同じ送り先は 1 行', async () => {
    await expect(insertSub('https://web.push.apple.com/abc')).resolves.toBeTruthy()
    await expect(insertSub('https://web.push.apple.com/abc')).rejects.toThrow(/UNIQUE constraint failed/)
    await expect(insertSub('http://example.com/x')).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('人の財布と支払元(§1.18・表 PF の「起きない」)', () => {
  const walletOf = async (email: string) =>
    (await db.prepare("SELECT a.id, a.name FROM assets a JOIN users u ON u.id = a.owner_id WHERE u.email = ? AND a.kind = 'wallet'").bind(email).all<{ id: number; name: string }>()).results
  it('利用者を入れると、その人の財布が 1 つできる(トリガー users_wallet)。名義の財布は 1 人に 1 つ', async () => {
    await addUser('wallet-owner@example.com', '財布さん')
    const w = await walletOf('wallet-owner@example.com')
    expect(w.map((x) => x.name)).toEqual(['財布さんの財布'])
    const owner = (await db.prepare("SELECT id FROM users WHERE email = 'wallet-owner@example.com'").first<{ id: number }>())!.id
    await expect(
      db.prepare("INSERT INTO assets (name, kind, sort_order, created_at, owner_id) VALUES ('2 つ目', 'wallet', 1, ?, ?)").bind(now, owner).run(),
    ).rejects.toThrow(/UNIQUE constraint failed/)
  })
  it('呼び名が同じ利用者は入れられない(財布の名前が重なる。ON CONFLICT DO NOTHING でもトリガーの失敗で断られる)', async () => {
    await addUser('same-name-1@example.com', '同じ名前')
    await expect(addUser('same-name-2@example.com', '同じ名前')).rejects.toThrow(/UNIQUE constraint failed: assets.name/)
    expect(await db.prepare("SELECT 1 FROM users WHERE email = 'same-name-2@example.com'").first()).toBeNull()
  })
  it('決済方法が財布なら出る資産は人の財布、出る資産が人の財布なら決済方法は財布(作る・直す。支出と繰り返し入力)', async () => {
    const [w] = await walletOf('wallet-owner@example.com')
    await expect(insertEntry({ paymentMethod: 'wallet', from: null })).rejects.toThrow(/wallet payment and wallet asset must match/)
    await expect(insertEntry({ paymentMethod: 'wallet', from: assetA })).rejects.toThrow(/wallet payment and wallet asset must match/) // 名義の無い財布
    await expect(insertEntry({ paymentMethod: 'rakuten_card', from: w!.id })).rejects.toThrow(/wallet payment and wallet asset must match/)
    const id = await insertEntry({ paymentMethod: 'wallet', from: w!.id })
    await expect(db.prepare("UPDATE entries SET payment_method = 'rakuten_card' WHERE id = ?").bind(id).run()).rejects.toThrow(/must match/)
    await expect(db.prepare('UPDATE entries SET from_asset_id = NULL WHERE id = ?').bind(id).run()).rejects.toThrow(/must match/)
    await db.prepare("UPDATE entries SET payment_method = 'rakuten_card', from_asset_id = NULL WHERE id = ?").bind(id).run()
    // 収入・資金移動は決済方法を持たないので掛けない(資金移動は人の財布から出せる)
    await expect(insertEntry({ kind: 'transfer', from: w!.id, paymentMethod: null })).resolves.toBeTruthy()
    const recurring = (pm: string, from: number | null) =>
      db
        .prepare(
          `INSERT INTO recurring_entries (client_request_id, kind, name, category_id, amount, payment_method, from_asset_id, day_of_month, next_on, created_by, created_at, updated_at)
           VALUES (?, 'expense', '家賃', 1, 100, ?, ?, 1, '2026-12-01', ?, ?, ?)`,
        )
        .bind(`rw-${++seq}`, pm, from, userId, now, now)
        .run()
    await expect(recurring('wallet', null)).rejects.toThrow(/must match/)
    await expect(recurring('household_other', w!.id)).rejects.toThrow(/must match/)
    const r = (await recurring('wallet', w!.id)).meta.last_row_id
    await expect(db.prepare("UPDATE recurring_entries SET payment_method = 'household_other' WHERE id = ?").bind(r).run()).rejects.toThrow(/must match/)
  })
  it('PF7: 立て替えの支出は明細データを持たない(紐づける・立て替えに直すのどちらの順でも断る)', async () => {
    const [w] = await walletOf('wallet-owner@example.com')
    const imp = (
      await db
        .prepare("INSERT INTO statement_imports (client_request_id, source, imported_at, rows_in_file, rows_new, rows_changed, rows_missing) VALUES (?, 'rakuten_card', ?, 0, 0, 0, 0)")
        .bind(`pf7-${++seq}`, now)
        .run()
    ).meta.last_row_id
    const insertRow = (entryId: number | null) =>
      db
        .prepare(
          "INSERT INTO statement_rows (import_id, source, row_key, occurred_on, description, direction, amount, fee, entry_id, entry_origin) VALUES (?, 'rakuten_card', ?, '2026-11-01', 'x', 'out', 100, 0, ?, ?)",
        )
        .bind(imp, `pf7-row-${++seq}`, entryId, entryId === null ? null : 'person')
        .run()
    const advance = await insertEntry({ paymentMethod: 'wallet', from: w!.id })
    await expect(insertRow(advance)).rejects.toThrow(/wallet_with_statement/)
    const rowId = (await insertRow(null)).meta.last_row_id
    await expect(db.prepare("UPDATE statement_rows SET entry_id = ?, entry_origin = 'person' WHERE id = ?").bind(advance, rowId).run()).rejects.toThrow(/wallet_with_statement/)
    const card = await insertEntry({ paymentMethod: 'rakuten_card' })
    await db.prepare("UPDATE statement_rows SET entry_id = ?, entry_origin = 'person' WHERE id = ?").bind(card, rowId).run()
    await expect(db.prepare("UPDATE entries SET payment_method = 'wallet', from_asset_id = ? WHERE id = ?").bind(w!.id, card).run()).rejects.toThrow(/wallet_with_statement/)
  })
  it('振込の記録は人ごと・月ごとに 1 つ。額は 0 以上・月は本当の月', async () => {
    const insert = (month: string, paid: number) =>
      db
        .prepare('INSERT INTO contribution_payments (user_id, month, due, paid, advances_total, registered_by, created_at) VALUES (?, ?, 100, ?, 0, ?, ?)')
        .bind(userId, month, paid, userId, now)
        .run()
    await insert('2030-01', 0)
    await expect(insert('2030-01', 5)).rejects.toThrow(/UNIQUE constraint failed/)
    await expect(insert('2030-02', -1)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert('2030-13', 1)).rejects.toThrow(/CHECK constraint failed/)
    await db.prepare('DELETE FROM contribution_payments WHERE user_id = ?').bind(userId).run()
  })
  it('振込のお祝いの印は人ごと・月ごとに 1 つ。月は本当の月・人は利用者(§1.27)', async () => {
    const insert = (user: number, month: string) => db.prepare('INSERT INTO contribution_celebrations (user_id, month, created_at) VALUES (?, ?, ?)').bind(user, month, now).run()
    await insert(userId, '2030-01')
    await expect(insert(userId, '2030-01')).rejects.toThrow(/UNIQUE constraint failed/)
    await expect(insert(userId, '2030-13')).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert(999999, '2030-02')).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await db.prepare('DELETE FROM contribution_celebrations WHERE user_id = ?').bind(userId).run()
  })
  it('負担額の履歴は人ごと・月ごとに 1 つ。額は 0 以上か NULL・月は本当の月・人は利用者', async () => {
    const insert = (user: number, month: string, amount: number | null) =>
      db.prepare('INSERT INTO contribution_amounts (user_id, from_month, amount) VALUES (?, ?, ?)').bind(user, month, amount).run()
    await insert(userId, '2030-01', 0)
    await insert(userId, '2030-02', null)
    await expect(insert(userId, '2030-01', 5)).rejects.toThrow(/UNIQUE constraint failed|PRIMARY KEY/)
    await expect(insert(userId, '2030-03', -1)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert(userId, '2030-13', 1)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert(999999, '2030-04', 1)).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await db.prepare('DELETE FROM contribution_amounts WHERE user_id = ?').bind(userId).run()
  })
})

describe('消した記録の id を使い回さない(データと照合 §1.1・移行 0010)', () => {
  it('入出金・レシート・在庫の動きは、いちばん大きい id を消しても次の行がその id にならない(AUTOINCREMENT)', async () => {
    const entry = await insertEntry()
    await db.prepare('DELETE FROM entries WHERE id = ?').bind(entry).run()
    expect(await insertEntry()).toBeGreaterThan(entry)

    const receipt = async () =>
      (
        await db
          .prepare("INSERT INTO receipts (client_request_id, uploaded_by, uploaded_at, ai_status, ai_attempt, ai_requested_at) VALUES (?, ?, ?, 'waiting', 1, ?)")
          .bind(`schema-receipt-${++seq}`, userId, now, now)
          .run()
      ).meta.last_row_id
    const r = await receipt()
    await db.prepare('DELETE FROM receipts WHERE id = ?').bind(r).run()
    expect(await receipt()).toBeGreaterThan(r)

    const item = (await db.prepare('INSERT INTO stock_items (name, notify_days, created_by, created_at) VALUES (?, 7, ?, ?)').bind(`schema-seq-${++seq}`, userId, now).run()).meta
      .last_row_id
    const move = async () =>
      (await db.prepare("INSERT INTO stock_moves (stock_item_id, kind, delta, counted, moved_by, moved_at) VALUES (?, 'use', -1, NULL, ?, ?)").bind(item, userId, now).run()).meta.last_row_id
    const m = await move()
    await db.prepare('DELETE FROM stock_moves WHERE id = ?').bind(m).run()
    expect(await move()).toBeGreaterThan(m)
  })
})

describe('§1.21 entry_history(表 EH の起きない組み合わせ)', () => {
  const insert = (via: string, doneBy: number | null) =>
    db.prepare("INSERT INTO entry_history (entry_id, action, via, done_by, done_at, snapshot) VALUES (1, 'delete', ?, ?, ?, '{}')").bind(via, doneBy, now).run()
  it('自動の突き合わせ(system)だけがした人を持たない: system で人あり・人の入口で人なしは CHECK で断る', async () => {
    await expect(insert('system', userId)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert('screen', null)).rejects.toThrow(/CHECK constraint failed/)
    await expect(insert('mcp', null)).rejects.toThrow(/CHECK constraint failed/)
    await insert('system', null)
    await insert('screen', userId)
    await db.prepare('DELETE FROM entry_history').run()
  })
  it('前の内容は JSON でなければ断る', async () => {
    await expect(
      db.prepare("INSERT INTO entry_history (entry_id, action, via, done_by, done_at, snapshot) VALUES (1, 'delete', 'screen', ?, ?, 'x')").bind(userId, now).run(),
    ).rejects.toThrow(/CHECK constraint failed/)
  })
})

describe('口座の内訳の表(移行 0014。データと照合 §1.3・§1.5・§1.18・§1.22・§1.23)', () => {
  it('家計の口座(名義の無い財布)は移行が 1 つ作り、2 つ目は入らない(表 AD の「家計の口座が無いことは起きない」)', async () => {
    expect((await db.prepare("SELECT count(*) AS n FROM assets WHERE kind = 'wallet' AND owner_id IS NULL").first<{ n: number }>())!.n).toBe(1)
    await expect(db.prepare("INSERT INTO assets (name, kind, sort_order, created_at) VALUES ('二つ目の口座', 'wallet', 1, ?)").bind(now).run()).rejects.toThrow(/UNIQUE constraint failed/)
  })
  it('決済方法の account_flow は card・bank・NULL だけ。楽天カードは card、その他の家計は bank', async () => {
    const flows = await db.prepare("SELECT code, account_flow FROM payment_methods WHERE code IN ('rakuten_card', 'household_other', 'wallet') ORDER BY code").all<{ code: string; account_flow: string | null }>()
    expect(flows.results).toEqual([
      { code: 'household_other', account_flow: 'bank' },
      { code: 'rakuten_card', account_flow: 'card' },
      { code: 'wallet', account_flow: null },
    ])
    await expect(db.prepare("UPDATE payment_methods SET account_flow = 'cash' WHERE code = 'wallet'").run()).rejects.toThrow(/CHECK constraint failed/)
  })
  it('繰り越すは 0 か 1', async () => {
    await expect(db.prepare('UPDATE item_categories SET carries_over = 2 WHERE id = 1').run()).rejects.toThrow(/CHECK constraint failed/)
  })
  it('結婚資金の月の額は本当の月・0 以上か NULL', async () => {
    await expect(db.prepare("INSERT INTO wedding_fund_amounts (from_month, amount) VALUES ('2026-13', 1)").run()).rejects.toThrow(/CHECK constraint failed/)
    await expect(db.prepare("INSERT INTO wedding_fund_amounts (from_month, amount) VALUES ('2026-12', -1)").run()).rejects.toThrow(/CHECK constraint failed/)
  })
  it('残高の更新の日は本当の日', async () => {
    await expect(
      db.prepare("INSERT INTO asset_balances (asset_id, recorded_on, amount, registered_by, created_at) VALUES (?, '2026-02-30', 1, ?, ?)").bind(assetA, userId, now).run(),
    ).rejects.toThrow(/CHECK constraint failed/)
  })
  it('もしもの時のお金は 1 行だけで、額は 0 以上', async () => {
    await expect(db.prepare("INSERT INTO emergency_fund (id, amount, updated_at) VALUES (2, 1, ?)").bind(now).run()).rejects.toThrow(/CHECK constraint failed/)
    await expect(db.prepare("INSERT INTO emergency_fund (id, amount, updated_at) VALUES (1, -1, ?)").bind(now).run()).rejects.toThrow(/CHECK constraint failed/)
  })
  it('特別費の精算済みは支出を指し、精算した日は本当の日', async () => {
    await expect(db.prepare("INSERT INTO extra_settlements (entry_id, settled_on, created_at) VALUES (999999, '2026-11-27', ?)").bind(now).run()).rejects.toThrow(/FOREIGN KEY constraint failed/)
    const e = await insertEntry()
    await expect(db.prepare("INSERT INTO extra_settlements (entry_id, settled_on, created_at) VALUES (?, '2026-02-30', ?)").bind(e, now).run()).rejects.toThrow(/CHECK constraint failed/)
  })
  it('口座の内訳の固めた値は残高の行を指し、残り予算ともしもの時のお金は 0 以上', async () => {
    const b = await db.prepare("INSERT INTO asset_balances (asset_id, recorded_on, amount, registered_by, created_at) VALUES (?, '2026-11-28', 1, ?, ?)").bind(assetA, userId, now).run()
    const id = b.meta.last_row_id
    const ins = (balanceId: number, budgetRest: number) =>
      db.prepare('INSERT INTO account_snapshots (balance_id, wedding, fixed, card_unbilled, receivable, reserved, budget_rest) VALUES (?, 0, 0, 0, 0, 0, ?)').bind(balanceId, budgetRest).run()
    await expect(ins(id, -1)).rejects.toThrow(/CHECK constraint failed/)
    await expect(db.prepare('INSERT INTO account_snapshots (balance_id, emergency, wedding, fixed, card_unbilled, receivable, reserved, budget_rest) VALUES (?, -1, 0, 0, 0, 0, 0, 0)').bind(id).run()).rejects.toThrow(/CHECK constraint failed/)
    await expect(ins(id + 1000, 0)).rejects.toThrow(/FOREIGN KEY constraint failed/)
    await ins(id, 0)
    await db.prepare('DELETE FROM account_snapshots').run()
  })
})

describe('ToDo のカテゴリ(§1.28)', () => {
  const insertTodo = (category: string) =>
    db
      .prepare("INSERT INTO todos (title, category, priority, created_at, created_by, updated_at) VALUES ('t', ?, 0, ?, ?, ?)")
      .bind(category, now, userId, now)
      .run()
  it('表の CHECK は TODO_CATEGORIES と同じ値', async () => {
    for (const c of TODO_CATEGORIES) await insertTodo(c)
    await expect(insertTodo('fun')).rejects.toThrow(/CHECK constraint failed/)
    await db.prepare('DELETE FROM todos').run()
  })
})
