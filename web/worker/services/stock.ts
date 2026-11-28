// 品物と在庫の見込み(表 S)を読んで組む。在庫の API(routes/stock.ts)と在庫の通知(notify.ts・表 N)が使う。正本: docs/設計/データと照合.md §1.14・§2.5
import { stockStatus, type StockStatus } from '../domain/stock'
import { stockWithQuantity } from '../db/reads/stock'
import { run, type Db } from '../db/run'
import { recentUses } from '../db/stock_moves'
import { jstDate } from '../../shared/dates'

export type StockOverviewItem = {
  id: number
  name: string
  notifyDays: number
  retired: boolean
  alerted: boolean
  quantity: number
  /** やめた品物は null(表 S に掛けない) */
  status: StockStatus | null
}

/** すべての品物と、やめていない品物の表 S。一覧の口と通知の判定(表 N)が使う */
export async function stockOverview(db: Db, now: Date): Promise<StockOverviewItem[]> {
  // 窓 = 品物ごとに新しい「使った」最大 4 つ(§2.5)
  const [items, uses] = await run(db, stockWithQuantity(), recentUses())
  const dates = new Map<number, string[]>()
  for (const u of uses) dates.set(u.stock_item_id, [...(dates.get(u.stock_item_id) ?? []), jstDate(new Date(u.moved_at))])
  const today = jstDate(now)
  return items.map((r) => {
    const retired = r.retired_at !== null
    return {
      id: r.id,
      name: r.name,
      notifyDays: r.notify_days,
      retired,
      alerted: r.alerted_at !== null,
      quantity: r.quantity,
      status: retired ? null : stockStatus({ quantity: r.quantity, useDatesNewestFirst: dates.get(r.id) ?? [], notifyDays: r.notify_days, today }),
    }
  })
}
