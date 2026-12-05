// 通知の送信。正本: docs/設計/データと照合.md §1.16・§4.18・ToDo の完了の通知の表 TT、基盤 §7、docs/仕様/要求.md「家族の ToDo」
// ToDo の完了の通知は DO(ToDo を完了にした後)から呼ぶ。HTTP の口は持たない(Access と §3.1 の判定を外す経路を作らない)
import { buildPushPayload, type VapidKeys } from '@block65/webcrypto-web-push'
import { deleteSubscription } from './db/push_subscriptions'
import { transactOk, type Db } from './db/run'
import { todoDoneNoticeTargets } from './db/reads/todos'
import type { Bindings } from './types'

/** 通知の口が受け取りを待つ時間(秒)。届かない端末へ翌日まで持ち越さない */
/** 通知の口への 1 つの送信を待つ上限(ミリ秒)。完了の口が返るのを、遅い・止まった通知の口で待たせ続けない(過ぎたら failed = 送り直さない) */
const PUSH_TIMEOUT_MS = 10_000
const TTL_SECONDS = 24 * 60 * 60

function vapidKeys(env: Bindings): VapidKeys {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env
  // 鍵が無ければ送れない(DO が記録する)
  if (!publicKey || !privateKey || !subject) throw new Error('vapid_not_configured')
  return { publicKey, privateKey, subject }
}

type PushTarget = { sub: { id: number; endpoint: string; p256dh: string; auth: string }; data: { title: string; body: string; url: string } }
export type SendCount = { sent: number; removed: number; failed: number }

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
    status = (await fetch(sub.endpoint, { ...payload, signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) })).status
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

/**
 * ToDo の完了の通知(表 TT。R3 = tx → 送る)。完了の口の tx の後に、tx で送る先(完了したら知らせる人の購読。完了にした本人を除く)を読み、送る。
 * 読むまでに完了を戻した・消した ToDo には送らない(行が無い)。送り直さない(完了を戻してもう一度完了にしたら、そのときにまた送る = 表 TT の TT2)
 */
export async function sendTodoDoneNotice(env: Bindings, db: Db, todoId: number): Promise<SendCount> {
  const targets = transactOk(db, (t) => t.all(todoDoneNoticeTargets(todoId)))
  if (targets.length === 0) return { sent: 0, removed: 0, failed: 0 }
  return sendPushes(
    vapidKeys(env),
    db,
    targets.map((x) => ({
      sub: { id: x.subscription_id, endpoint: x.endpoint, p256dh: x.p256dh, auth: x.auth },
      // 題は「ToDo 完了」・本文はやること(2026-12-05 モック承認「「夫が完了した」は「todo完了」でいい」)
      data: { title: 'ToDo 完了', body: x.title, url: '/' },
    })),
  )
}
