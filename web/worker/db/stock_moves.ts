// 品物の数の動き(stock_moves)。正本: docs/設計/データと照合.md §1.15・§2.5・表 U
import { QUANTITY_SQL } from './parts'

/** 窓 = 品物ごとに新しい「使った」最大 4 つ(§2.5)。batch に入れる */
export function recentUsesStmt(db: D1Database) {
  return db.prepare(
    `SELECT stock_item_id, moved_at FROM (
       SELECT stock_item_id, moved_at,
              ROW_NUMBER() OVER (PARTITION BY stock_item_id ORDER BY moved_at DESC, id DESC) AS rn
       FROM stock_moves WHERE kind = 'use'
     ) WHERE rn <= 4 ORDER BY stock_item_id, rn`,
  )
}

/** 品物ごとの最新の動き */
export async function listLatestMoves(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT m.stock_item_id, m.id, m.kind, m.moved_at FROM stock_moves m
       WHERE m.id = (SELECT MAX(id) FROM stock_moves WHERE stock_item_id = m.stock_item_id)`,
    )
    .all<{ stock_item_id: number; id: number; kind: string; moved_at: string }>()
  return results
}

/** 登録した品物(名前で引く)の最初の数を入れ直しとして入れる。batch で品物を入れる文の後に置く */
export function insertFirstCountStmt(db: D1Database, name: string, count: number, movedBy: number, at: string) {
  return db
    .prepare(
      `INSERT INTO stock_moves (stock_item_id, kind, delta, counted, moved_by, moved_at)
       SELECT id, 'count', ?, ?, ?, ? FROM stock_items WHERE name = ?`,
    )
    .bind(count, count, movedBy, at, name)
}

/** 「使った」を入れる(やめていなくて数が 1 以上のときだけ)。入れた結果(meta)を返す */
export async function insertUse(db: D1Database, id: number, movedBy: number, at: string) {
  const res = await db
    .prepare(
      `INSERT INTO stock_moves (stock_item_id, kind, delta, counted, moved_by, moved_at)
       SELECT s.id, 'use', -1, NULL, ?, ? FROM stock_items s
       WHERE s.id = ? AND s.retired_at IS NULL AND ${QUANTITY_SQL} >= 1`,
    )
    .bind(movedBy, at, id)
    .run()
  return res.meta
}

/** 今の数 count への入れ直しを入れる(やめていないときだけ。delta = count − n(s))。入れた結果(meta)を返す */
export async function insertCount(db: D1Database, id: number, count: number, movedBy: number, at: string) {
  const res = await db
    .prepare(
      `INSERT INTO stock_moves (stock_item_id, kind, delta, counted, moved_by, moved_at)
       SELECT s.id, 'count', ? - ${QUANTITY_SQL}, ?, ?, ? FROM stock_items s
       WHERE s.id = ? AND s.retired_at IS NULL`,
    )
    .bind(count, count, movedBy, at, id)
    .run()
  return res.meta
}

/** 「使った」を消す(cutoff 以後・品物の最新・品物をやめていないときだけ)。消した行の数を返す */
export async function deleteUse(db: D1Database, id: number, moveId: number, cutoff: string) {
  const res = await db
    .prepare(
      `DELETE FROM stock_moves
       WHERE id = ? AND stock_item_id = ? AND kind = 'use' AND moved_at >= ?
         AND NOT EXISTS (SELECT 1 FROM stock_moves later WHERE later.stock_item_id = ? AND later.id > ?)
         AND EXISTS (SELECT 1 FROM stock_items s WHERE s.id = ? AND s.retired_at IS NULL)`,
    )
    .bind(moveId, id, cutoff, id, moveId, id)
    .run()
  return res.meta.changes
}

/** 品物の「使った」の動き 1 つと、その後に動きがあるか */
export async function useMove(db: D1Database, id: number, moveId: number) {
  return db
    .prepare(
      `SELECT moved_at, EXISTS (SELECT 1 FROM stock_moves later WHERE later.stock_item_id = m.stock_item_id AND later.id > m.id) AS has_later
       FROM stock_moves m WHERE m.id = ? AND m.stock_item_id = ? AND m.kind = 'use'`,
    )
    .bind(moveId, id)
    .first<{ moved_at: string; has_later: number }>()
}
