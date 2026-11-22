// 商品カテゴリ(categories)。正本: docs/設計/データと照合.md §1.3

/** すべての商品カテゴリの id とやめた時刻(保存で選べる商品カテゴリの確かめ。§1.6) */
export async function listCategoryRetirements(db: D1Database) {
  const { results } = await db.prepare('SELECT id, retired_at FROM categories').all<{ id: number; retired_at: string | null }>()
  return results
}

/** 新しい商品カテゴリを並びの最後に入れる。名前が重なれば UNIQUE で投げる */
export async function insertCategory(db: D1Database, name: string, kind: string) {
  const res = await db
    .prepare('INSERT INTO categories (name, sort_order, kind) VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories), ?)')
    .bind(name, kind)
    .run()
  return res.meta.last_row_id
}

export async function listCategoryIds(db: D1Database) {
  const { results } = await db.prepare('SELECT id FROM categories').all<{ id: number }>()
  return results
}

/** 並びを入れ直す 1 行。batch に入れる */
export function setSortOrderStmt(db: D1Database, id: number, sortOrder: number) {
  return db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?').bind(sortOrder, id)
}

export async function categoryRetiredAndKind(db: D1Database, id: number) {
  return db.prepare('SELECT retired_at, kind FROM categories WHERE id = ?').bind(id).first<{ retired_at: string | null; kind: string }>()
}

/**
 * 名前・並び・種類を変える・やめる/戻す(渡さない値は今のまま)。batch に入れる。
 * retired: undefined = 変えない・true = やめる(やめた時刻は前の値を保つ)・false = 戻す
 */
export function updateCategoryStmt(
  db: D1Database,
  id: number,
  b: { name?: string; sortOrder?: number; kind?: string; retired?: boolean },
  now: string,
) {
  return db
    .prepare(
      `UPDATE categories SET
         name = COALESCE(?, name),
         sort_order = COALESCE(?, sort_order),
         kind = COALESCE(?, kind),
         retired_at = CASE WHEN ? IS NULL THEN retired_at WHEN ? = 1 THEN COALESCE(retired_at, ?) ELSE NULL END
       WHERE id = ?`,
    )
    .bind(b.name ?? null, b.sortOrder ?? null, b.kind ?? null, b.retired === undefined ? null : 1, b.retired ? 1 : 0, now, id)
}

export async function categoryKind(db: D1Database, id: number) {
  return db.prepare('SELECT kind FROM categories WHERE id = ?').bind(id).first<{ kind: string }>()
}

/** 商品カテゴリの名前と種類の並び(推移の画面) */
export async function listCategoryNames(db: D1Database) {
  const { results } = await db.prepare('SELECT id, name, kind FROM categories ORDER BY sort_order, id').all<{ id: number; name: string; kind: string }>()
  return results
}

/** やめていない商品カテゴリのうち、種類が kinds でないもの(AI の読み取りに渡す) */
export async function listActiveCategoriesExceptKinds(db: D1Database, kinds: string[]) {
  const { results } = await db
    .prepare('SELECT id, name FROM categories WHERE retired_at IS NULL AND kind NOT IN (SELECT value FROM json_each(?)) ORDER BY sort_order')
    .bind(JSON.stringify(kinds))
    .all<{ id: number; name: string }>()
  return results
}

/** その商品カテゴリのやめた時刻(無ければ 0 行)。batch に入れる */
export function categoryRetiredAtStmt(db: D1Database, id: number) {
  return db.prepare('SELECT retired_at FROM categories WHERE id = ?').bind(id)
}

/** やめていない商品カテゴリの並び。batch に入れる */
export function activeCategoriesStmt(db: D1Database) {
  return db.prepare('SELECT id, name FROM categories WHERE retired_at IS NULL ORDER BY sort_order, id')
}
