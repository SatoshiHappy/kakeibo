// 商品カテゴリの種類の参照の表(item_category_kinds)。正本: docs/設計/データと照合.md §1.3
import { z } from 'zod'
import { flag } from './columns'
import { read } from './run'

/** その種類があれば 1 行 */
export const kindExists = read('SELECT 1 AS ok FROM item_category_kinds WHERE code = ?', z.strictObject({ ok: flag }), (code: string) => [code])
