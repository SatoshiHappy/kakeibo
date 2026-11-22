// 通知の宛先(push_subscriptions)。正本: docs/設計/データと照合.md §1.16、基盤 §7

/** 購読を登録する。同じ送り先なら鍵と利用者を書き換える(端末の登録し直し) */
export async function upsertSubscription(db: D1Database, userId: number, s: { endpoint: string; p256dh: string; auth: string }, now: string) {
  await db
    .prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = excluded.updated_at`,
    )
    .bind(userId, s.endpoint, s.p256dh, s.auth, now, now)
    .run()
}

export async function deleteSubscriptionByEndpoint(db: D1Database, endpoint: string) {
  await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run()
}

export async function listSubscriptions(db: D1Database) {
  const { results } = await db
    .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions ORDER BY id')
    .all<{ id: number; endpoint: string; p256dh: string; auth: string }>()
  return results
}

export async function deleteSubscription(db: D1Database, id: number) {
  await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(id).run()
}
