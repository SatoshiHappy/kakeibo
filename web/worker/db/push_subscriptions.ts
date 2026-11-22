// 通知の宛先(push_subscriptions)。正本: docs/設計/データと照合.md §1.16、基盤 §7
import { z } from 'zod'
import { int, text } from './columns'
import { read, write } from './run'

/** 購読を登録する。同じ送り先なら鍵と利用者を書き換える(端末の登録し直し) */
export const upsertSubscription = write(
  `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at`,
  (userId: number, s: { endpoint: string; p256dh: string; auth: string }, now: string) => [userId, s.endpoint, s.p256dh, s.auth, now, now],
)

export const deleteSubscriptionByEndpoint = write('DELETE FROM push_subscriptions WHERE endpoint = ?', (endpoint: string) => [endpoint])

export const listSubscriptions = read(
  'SELECT id, endpoint, p256dh, auth FROM push_subscriptions ORDER BY id',
  z.strictObject({ id: int, endpoint: text, p256dh: text, auth: text }),
)

export const deleteSubscription = write('DELETE FROM push_subscriptions WHERE id = ?', (id: number) => [id])
