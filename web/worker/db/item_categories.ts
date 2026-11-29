// 商品カテゴリ(item_categories)。正本: docs/設計/データと照合.md §1.3
import { z } from 'zod'
import { int, text, textOrNull } from './columns'
import { read, write } from './run'

/** すべての商品カテゴリの id とやめた時刻(保存で選べる商品カテゴリの確かめ。§1.6) */
export const itemCategoryRetirements = read('SELECT id, retired_at FROM item_categories', z.strictObject({ id: int, retired_at: textOrNull }))

/** 商品カテゴリを入れる・直す文が、名前の重なり(UNIQUE)で断られた誤りか */
export const isDuplicateItemCategoryName = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: item_categories.name')
/** 未分類などの決まった商品カテゴリをやめようとして、トリガーに断られた誤りか */
export const isSystemCategoryRetire = (e: unknown) => e instanceof Error && e.message.includes('system category cannot be retired')
/** 止めていない繰り返し入力が指す商品カテゴリをやめようとして、トリガーに断られた誤りか */
export const isUsedByRecurring = (e: unknown) => e instanceof Error && e.message.includes('category used by recurring expense')

/** 新しい商品カテゴリを並びの最後に入れる。名前が重なれば UNIQUE で投げる */
export const insertItemCategory = write(
  'INSERT INTO item_categories (name, sort_order, kind, carries_over) VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM item_categories), ?, ?)',
  (name: string, kind: string, carriesOver: boolean) => [name, kind, carriesOver ? 1 : 0],
)

export const itemCategoryIds = read('SELECT id FROM item_categories', z.strictObject({ id: int }))

/** 並びを入れ直す 1 行 */
export const setSortOrder = write('UPDATE item_categories SET sort_order = ? WHERE id = ?', (id: number, sortOrder: number) => [sortOrder, id])

/** その商品カテゴリのやめた時刻と種類(無ければ 0 行) */
export const itemCategoryState = read(
  'SELECT retired_at, kind FROM item_categories WHERE id = ?',
  z.strictObject({ retired_at: textOrNull, kind: text }),
  (id: number) => [id],
)

/**
 * 名前・並び・種類・繰り越すかを変える・やめる/戻す(渡さない値は今のまま)。
 * retired: undefined = 変えない・true = やめる(やめた時刻は前の値を保つ)・false = 戻す
 */
export const updateItemCategory = write(
  `UPDATE item_categories SET
     name = COALESCE(?, name),
     sort_order = COALESCE(?, sort_order),
     kind = COALESCE(?, kind),
     carries_over = COALESCE(?, carries_over),
     retired_at = CASE WHEN ? IS NULL THEN retired_at WHEN ? = 1 THEN COALESCE(retired_at, ?) ELSE NULL END
   WHERE id = ?`,
  (id: number, b: { name?: string; sortOrder?: number; kind?: string; retired?: boolean; carriesOver?: boolean }, now: string) => [
    b.name ?? null,
    b.sortOrder ?? null,
    b.kind ?? null,
    b.carriesOver === undefined ? null : b.carriesOver ? 1 : 0,
    b.retired === undefined ? null : 1,
    b.retired ? 1 : 0,
    now,
    id,
  ],
)

/** 商品カテゴリの名前と種類の並び(推移の画面) */
export const itemCategoryNames = read('SELECT id, name, kind FROM item_categories ORDER BY sort_order, id', z.strictObject({ id: int, name: text, kind: text }))

/** やめていない商品カテゴリのうち、種類が kinds でないもの(AI の読み取りに渡す) */
export const activeItemCategoriesExceptKinds = read(
  'SELECT id, name FROM item_categories WHERE retired_at IS NULL AND kind NOT IN (SELECT value FROM json_each(?)) ORDER BY sort_order',
  z.strictObject({ id: int, name: text }),
  (kinds: string[]) => [JSON.stringify(kinds)],
)

/** やめていない商品カテゴリの並び */
export const activeItemCategories = read('SELECT id, name FROM item_categories WHERE retired_at IS NULL ORDER BY sort_order, id', z.strictObject({ id: int, name: text }))
