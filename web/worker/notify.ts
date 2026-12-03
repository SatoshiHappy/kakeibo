// 通知の判定と送信。正本: docs/設計/データと照合.md 表 N・§1.16、基盤 §7、docs/仕様/要求.md「家族の ToDo」
// 在庫の通知は毎日 1 回の Cron Trigger(scheduled)から、ToDo の通知は DO(ToDo を足した後と Alarm)から呼ぶ。HTTP の口は持たない(Access と §3.1 の判定を外す経路を作らない)
import { buildPushPayload, type VapidKeys } from '@block65/webcrypto-web-push'
import { deleteSubscription, listSubscriptions } from './db/push_subscriptions'
import { transactOk, type Db } from './db/run'
import { clearAlerted, markAlerted } from './db/stock_items'
import { cancelTodoNotices, dueTodoNotices, markTodosNotified, nextTodoNoticeAt } from './db/todos'
import { deleteTodoRecipients } from './db/todo_recipients'
import { todoNoticeTargets } from './db/reads/todos'
import { stockOverview, type StockOverviewItem } from './services/stock'
import { nowIso } from '../shared/dates'
import type { Bindings } from './types'
import type { StockStatus } from './domain/stock'
import { must } from '../shared/must'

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
  Object.assign(out, await sendPushes(vapid, db, subs.map((sub) => ({ sub, data }))))
  return out
}

type PushTarget = { sub: { id: number; endpoint: string; p256dh: string; auth: string }; data: { title: string; body: string; url: string } }
type SendCount = { sent: number; removed: number; failed: number }

/**
 * 宛先ごとに送る(tx の外。宛先どうしは並べて送る。送り直さない = データと照合 §0 の代償)。購読をやめた宛先(404・410)を消すのは宛先ごとの tx
 * (送るのを待つ間はほかの要求が割り込むので、宛先の id で指す。もう無ければ 0 行)
 */
async function sendPushes(vapid: VapidKeys, db: Db, targets: PushTarget[]): Promise<SendCount> {
  const results = await Promise.all(targets.map((target) => sendPush(vapid, db, target)))
  return {
    sent: results.filter((r) => r === 'sent').length,
    removed: results.filter((r) => r === 'removed').length,
    failed: results.filter((r) => r === 'failed').length,
  }
}

async function sendPush(vapid: VapidKeys, db: Db, { sub, data }: PushTarget): Promise<keyof SendCount> {
  let status: number
  try {
    const payload = await buildPushPayload(
      { data, options: { ttl: TTL_SECONDS } },
      { endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      vapid,
    )
    status = (await fetch(sub.endpoint, payload)).status
  } catch (e) {
    // 中身は出さず種類だけを記録する
    console.error('push_failed', e instanceof Error ? e.name : 'unknown')
    return 'failed'
  }
  if (status >= 200 && status < 300) return 'sent'
  if (status === 404 || status === 410) {
    // 端末が購読をやめた
    transactOk(db, (t) => t.run(deleteSubscription(sub.id)))
    return 'removed'
  }
  console.error('push_failed', status)
  return 'failed'
}

export type TodoNoticeRun = SendCount & { notified: number[]; skipped: number[]; next: string | null }

/**
 * ToDo の通知(表 TN。R3 = tx → 送る)。1 回目の tx で、時刻の来たまだの通知のうち、完了していないものに送った印を書き(書いてから送る = 2 回走っても 2 通にならない)
 * 宛先の購読を読む。完了していたものは通知を取り消す(TN4。時刻と宛先を消す = 画面に「送りました」を出さず、完了を戻しても送らない)。消したものは行が無い。
 * 次に掛ける時刻(まだの通知の一番早い時刻)も同じ tx で読む
 */
export async function deliverTodoNotices(env: Bindings, db: Db, now: Date): Promise<TodoNoticeRun> {
  const at = nowIso(now)
  const { vapid, live, skipped, targets, next } = transactOk(db, (t) => {
    const due = t.all(dueTodoNotices(at))
    const live = due.filter((d) => d.done_at === null)
    const skipped = due.filter((d) => d.done_at !== null).map((d) => d.id)
    const liveIds = live.map((d) => d.id)
    // 鍵が無ければ印を書く前に投げて tx ごと戻す(印を書くと二度と送らない)
    const vapid = live.length > 0 ? vapidKeys(env) : null
    if (live.length > 0) t.run(markTodosNotified(liveIds, at))
    if (skipped.length > 0) t.run(cancelTodoNotices(skipped), deleteTodoRecipients(skipped))
    return {
      vapid,
      live,
      skipped,
      targets: live.length === 0 ? [] : t.all(todoNoticeTargets(liveIds)),
      next: t.first(nextTodoNoticeAt())?.at ?? null,
    }
  })
  if (vapid === null) return { sent: 0, removed: 0, failed: 0, notified: [], skipped, next }
  const titles = new Map(live.map((d) => [d.id, d.title]))
  const sent = await sendPushes(
    vapid,
    db,
    targets.map((x) => ({
      sub: { id: x.subscription_id, endpoint: x.endpoint, p256dh: x.p256dh, auth: x.auth },
      data: { title: `${x.from_name}から`, body: must(titles.get(x.todo_id), '宛先は送る ToDo から読んだ'), url: '/' },
    })),
  )
  return { ...sent, notified: live.map((d) => d.id), skipped, next }
}
