// 在庫の通知の判定と送信。正本: docs/設計/データと照合.md 表 N・§1.16、基盤 §7
// 毎日 1 回の Cron Trigger(scheduled)から呼ぶ。HTTP の口は持たない(Access と §3.1 の判定を外す経路を作らない)
import { buildPushPayload, type VapidKeys } from '@block65/webcrypto-web-push'
import { deleteSubscription, listSubscriptions } from './db/push_subscriptions'
import { transactOk, type Db } from './db/run'
import { clearAlerted, markAlerted } from './db/stock_items'
import { stockOverview, type StockOverviewItem } from './services/stock'
import { nowIso } from '../shared/dates'
import type { Bindings } from './types'
import type { StockStatus } from './domain/stock'

/** 通知の口が受け取りを待つ時間(秒)。翌日の判定より前に切れる */
const TTL_SECONDS = 24 * 60 * 60

export type AlertRun = { alerted: number[]; cleared: number[]; sent: number; removed: number; failed: number }

function vapidKeys(env: Bindings): VapidKeys {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env
  // 鍵の無いまま判定だけ進めると alerted_at が入って通知が二度と出ないので、書く前に止める
  if (!publicKey || !privateKey || !subject) throw new Error('vapid_not_configured')
  return { publicKey, privateKey, subject }
}

/** 通知の本文の 1 行(品物 1 つ) */
export function alertLine(item: { name: string; status: StockStatus }) {
  const f = item.status.forecast
  if (f === null) return `${item.name}(残り 0)`
  // 画面の文言(src/lib/stock.ts)と同じ: 負は「なくなる日を過ぎた」
  return f.daysLeft < 0 ? `${item.name}(なくなる日を過ぎた)` : `${item.name}(あと${f.daysLeft}日)`
}

/**
 * 表 N(R3 = tx → 外を待つ → tx。基盤 §9.2)。1 回目の tx で読んで印を書き、宛先を読む(書いてから送る = 同じ判定が 2 回走っても 2 通にならない)。
 * 送るのを待つ間はほかの要求が割り込むので、購読をやめた宛先を消すのは宛先ごとの後の tx(宛先の id で指す。もう無ければ 0 行)
 */
export async function runStockAlerts(env: Bindings, db: Db, now: Date): Promise<AlertRun> {
  const vapid = vapidKeys(env)
  const at = nowIso(now)
  const { toSend, cleared, subs } = transactOk(db, (t) => {
    const items = stockOverview(t, now).filter((i): i is StockOverviewItem & { status: StockStatus } => i.status !== null) // やめた品物は掛けない
    const n1 = items.filter((i) => i.status.state === 'soon' && !i.alerted)
    const n3 = items.filter((i) => i.status.state === 'ok' && i.alerted)
    if (n1.length + n3.length === 0) return { toSend: n1, cleared: n3, subs: [] }
    t.run(...n1.map((i) => markAlerted(i.id, at)), ...n3.map((i) => clearAlerted(i.id)))
    return { toSend: n1, cleared: n3, subs: n1.length === 0 ? [] : t.all(listSubscriptions()) }
  })
  const out: AlertRun = { alerted: toSend.map((i) => i.id), cleared: cleared.map((i) => i.id), sent: 0, removed: 0, failed: 0 }
  if (toSend.length === 0) return out

  const data = { title: '在庫アラート', body: toSend.map(alertLine).join('・'), url: '/stock' }
  for (const sub of subs) {
    let status: number
    try {
      const payload = await buildPushPayload(
        { data, options: { ttl: TTL_SECONDS } },
        { endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        vapid,
      )
      status = (await fetch(sub.endpoint, payload)).status
    } catch (e) {
      // 送り直さない(データと照合 §0 の代償)。中身は出さず種類だけを記録する
      console.error('push_failed', e instanceof Error ? e.name : 'unknown')
      out.failed += 1
      continue
    }
    if (status >= 200 && status < 300) {
      out.sent += 1
    } else if (status === 404 || status === 410) {
      // 端末が購読をやめた
      transactOk(db, (t) => t.run(deleteSubscription(sub.id)))
      out.removed += 1
    } else {
      console.error('push_failed', status)
      out.failed += 1
    }
  }
  return out
}
