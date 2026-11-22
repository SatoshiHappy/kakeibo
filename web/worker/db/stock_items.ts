// 消耗品の品物(stock_items)。正本: docs/設計/データと照合.md §1.14

/** すべての品物の id とやめた時刻(保存で選べる品物の確かめ。§1.6) */
export async function listStockRetirements(db: D1Database) {
  const { results } = await db.prepare('SELECT id, retired_at FROM stock_items').all<{ id: number; retired_at: string | null }>()
  return results
}

/** 確かめて保存の画面の品物の並び。batch に入れる */
export function stockChoicesStmt(db: D1Database) {
  return db.prepare('SELECT id, name, retired_at IS NOT NULL AS retired FROM stock_items ORDER BY name, id')
}

/** やめていない品物(AI の読み取りに渡す) */
export async function listActiveStockItems(db: D1Database) {
  const { results } = await db.prepare('SELECT id, name FROM stock_items WHERE retired_at IS NULL ORDER BY id').all<{ id: number; name: string }>()
  return results
}

export async function stockRetiredAt(db: D1Database, id: number) {
  return db.prepare('SELECT retired_at FROM stock_items WHERE id = ?').bind(id).first<{ retired_at: string | null }>()
}

/** 品物を入れる。名前が重なれば UNIQUE で投げる。batch に入れる */
export function insertStockItemStmt(db: D1Database, name: string, notifyDays: number, createdBy: number, at: string) {
  return db.prepare('INSERT INTO stock_items (name, notify_days, created_by, created_at) VALUES (?, ?, ?, ?)').bind(name, notifyDays, createdBy, at)
}

export async function stockItemIdByName(db: D1Database, name: string) {
  return db.prepare('SELECT id FROM stock_items WHERE name = ?').bind(name).first<{ id: number }>()
}

/**
 * 名前・知らせる日数を直す・やめる/戻す(渡さない値は今のまま)。変えた行の数を返す。名前が重なれば UNIQUE で投げる。
 * retired: undefined = 変えない・true = やめる(やめた時刻は前の値を保つ)・false = 戻す
 */
export async function updateStockItem(db: D1Database, id: number, b: { name?: string; notifyDays?: number; retired?: boolean }, now: string) {
  const res = await db
    .prepare(
      `UPDATE stock_items SET
         name = COALESCE(?, name),
         notify_days = COALESCE(?, notify_days),
         retired_at = CASE WHEN ? IS NULL THEN retired_at WHEN ? = 1 THEN COALESCE(retired_at, ?) ELSE NULL END
       WHERE id = ?`,
    )
    .bind(b.name ?? null, b.notifyDays ?? null, b.retired === undefined ? null : 1, b.retired ? 1 : 0, now, id)
    .run()
  return res.meta.changes
}

/** 知らせた印を入れる(まだ入っていないときだけ)。batch に入れる */
export function markAlertedStmt(db: D1Database, id: number, at: string) {
  return db.prepare('UPDATE stock_items SET alerted_at = ? WHERE id = ? AND alerted_at IS NULL').bind(at, id)
}

/** 知らせた印を外す。batch に入れる */
export function clearAlertedStmt(db: D1Database, id: number) {
  return db.prepare('UPDATE stock_items SET alerted_at = NULL WHERE id = ?').bind(id)
}
