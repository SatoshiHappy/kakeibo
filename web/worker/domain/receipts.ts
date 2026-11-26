// レシートの読み取りの表示(表 R)と、保存した AI の読み取りを今の名前にする計算。正本: docs/設計/データと照合.md §2.1・表 R
import type { ReceiptRow } from '../db/reads/receipts'

export const READ_TIMEOUT_SECONDS = 5 * 60

export type ReadDisplay = 'reading' | 'timed_out' | 'read' | 'failed'

/** 表 R: 読み取りの状態の表示。5 分以下は読み取り中、5 分を超えると時間切れ。 */
export function readDisplay(status: ReceiptRow['ai_status'], requestedAt: string, now: Date): ReadDisplay {
  if (status === 'read') return 'read'
  if (status === 'failed') return 'failed'
  const elapsed = (now.getTime() - Date.parse(requestedAt)) / 1000
  return elapsed > READ_TIMEOUT_SECONDS ? 'timed_out' : 'reading'
}

/** 保存した AI の読み取りを今の口の名前にする(段 7 の前に読んだものは、商品の商品カテゴリが `categoryId`。保存した値は書き換えない) */
export function aiResultOf(text: string) {
  const r = JSON.parse(text) as { items?: unknown }
  if (!Array.isArray(r.items)) return r // 商品の無い形は契約の検査に任せる(500 で止まり、記録に残る)
  return { ...r, items: (r.items as Record<string, unknown>[]).map(({ categoryId, ...it }) => ('itemCategoryId' in it ? it : { ...it, itemCategoryId: categoryId })) }
}
