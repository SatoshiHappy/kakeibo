// 確かめて保存の画面の口の読み(いくつもの表を結ぶもの)。正本: docs/設計/データと照合.md §4.7

/** 商品カテゴリと、決まった役目(未分類など)。batch に入れる */
export function categoriesWithRoleStmt(db: D1Database) {
  return db.prepare(
    `SELECT c.id, c.name, c.kind, c.retired_at IS NOT NULL AS retired, sc.role AS systemRole
     FROM categories c LEFT JOIN system_categories sc ON sc.category_id = c.id ORDER BY c.sort_order, c.id`,
  )
}
