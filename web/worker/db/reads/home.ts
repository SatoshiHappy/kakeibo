// ホームの口の読み(2 つ以上の表に触れるもの)。正本: docs/設計/データと照合.md §4.5
import { z } from 'zod'
import { int } from '../columns'
import { read } from '../run'

/** 下書き = どの支出からも指されないレシート(§1.0)の数 */
export const draftCount = read('SELECT count(*) AS n FROM receipts r WHERE NOT EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_id = r.id)', z.strictObject({ n: int }))
