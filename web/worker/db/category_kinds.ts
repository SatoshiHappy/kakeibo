// 商品カテゴリの種類の参照の表(category_kinds)。正本: docs/設計/データと照合.md §1.3

export async function kindExists(db: D1Database, code: string) {
  return (await db.prepare('SELECT 1 FROM category_kinds WHERE code = ?').bind(code).first()) !== null
}
