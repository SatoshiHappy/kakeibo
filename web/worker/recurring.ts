// 毎月決まった支出を作る(Cron Trigger。正本: docs/設計/データと照合.md §1.17・表 Q)
import { WALLET } from './domain/paidFrom'
import { expenseCreatedByRequest, insertExpense } from './db/entries'
import { insertItem } from './db/items'
import { dueRecurring, type DueRecurringRow as Row } from './db/reads/recurring'
import { claimNext, recurringState, recurringVersion } from './db/recurring_entries'
import { transactOk, type RowOf, type Db } from './db/run'
import { matchWindowDays, reconcileStatements } from './services/reconcile'
import { SERVER_KEY } from '../shared/server-keys'
import { jstDate, nowIso } from '../shared/dates'
import { nextAfter } from './domain/recurring'
import type { Bindings } from './types'

/** 1 回の判定で作る支出の数の上限(全部の登録で合わせて)。1 つ作るのに D1 を 3 回呼ぶので、Worker の 1 回の呼び出しの上限(無料の 50 回)と在庫の通知の分を残す */
export const MAX_TOTAL_PER_RUN = 10

export type RecurringRun = { created: number; skipped: number; failed: number }

/** 表 Q: 止めていない登録の next_on が今日(日本時間)以前なら作る(Q1)。今日より後(Q2)・止めた(Q3)は作らない。
 * 作り切れなかった分(上限)は次の日の判定で続ける */
// async のまま: 毎日の判定(household-store.ts)が Promise.allSettled で部分ごとに受ける(同期で投げると残りの部分が流れない = 表 DJ の DJ10)
export async function runRecurring(env: Bindings, db: Db, now: Date): Promise<RecurringRun> {
  const today = jstDate(now)
  const results = transactOk(db, (t) => t.all(dueRecurring(today)))
  const out: RecurringRun = { created: 0, skipped: 0, failed: 0 }
  // 日付の古い順に 1 つずつ作る(上限に当たっても、1 つの登録だけが進み続けない)。上限は試した回数で数える(D1 の呼び出しの上限のため)
  const queue = results.map((r) => ({ r, on: r.next_on, updatedAt: r.updated_at }))
  for (let tries = 0; tries < MAX_TOTAL_PER_RUN; tries++) {
    const live = queue.filter((q) => q.on <= today)
    if (live.length === 0) break
    const q = live.reduce((a, b) => (b.on < a.on || (b.on === a.on && b.r.id < a.r.id) ? b : a))
    let result: CreateResult
    try {
      result = createOne(env, db, q.r, q, now)
    } catch (e) {
      // 1 つの登録の失敗で、ほかの登録と在庫の通知を止めない。tx ごと戻るので next_on も進んでいない(次の日にやり直す)
      console.error('recurring create failed', q.r.id, q.on, e)
      out.failed += 1
      queue.splice(queue.indexOf(q), 1)
      continue
    }
    if (result.kind === 'changed') {
      queue.splice(queue.indexOf(q), 1) // 読んだ後に直された・止められた・ほかの判定が進めた。次の日に読み直す
      continue
    }
    if (result.kind === 'created') out.created += 1
    else out.skipped += 1 // その日の支出がもうある(作り直さない。next_on は進めた)
    q.on = nextAfter(q.on, q.r.day_of_month)
    q.updatedAt = result.updatedAt
  }
  return out
}

type CreateResult = { kind: 'created' | 'exists'; updatedAt: string } | { kind: 'changed' }

/** tx の中で読んだ登録の版(登録は消さないので、いつも 1 行ある) */
function versionOf(rows: RowOf<typeof recurringVersion>[]): string {
  const [row] = rows
  if (!row) throw new Error('recurring: 登録の版が読めない')
  return row.updated_at
}

/** 1 つ作る(tx 1 回)。登録を読み直し、読んだ時の next_on・updated_at のままで止めていないときだけ、next_on を進めて支出を作る。
 * その日の支出がもうある(次に作る日を作った日に戻した)ときは作り直さず、next_on だけを進める */
export function createOne(env: Bindings, db: Db, r: Row, cur: { on: string; updatedAt: string }, now: Date): CreateResult {
  const { on } = cur
  const next = nextAfter(on, r.day_of_month)
  const key = `${SERVER_KEY.recurring}${r.id}-${on}`
  const at = nowIso(now)
  const w = matchWindowDays(env)
  return transactOk(db, (t): CreateResult => {
    const live = t.first(recurringState(r.id))
    // 読んだ後に直された・止められた・ほかの判定が進めた(次の日に読み直す)
    if (!live || live.ended_at !== null || live.next_on !== on || live.updated_at !== cur.updatedAt) return { kind: 'changed' }
    // 進めた版(同じ秒なら 1 秒進む)を読み、次の月の照らしに渡す(判定の時刻を渡すと、追いつく 2 回目以後が版の違いで断られる)
    if (t.first(expenseCreatedByRequest(key))) {
      const [, version] = t.run(claimNext(r.id, next, at), recurringVersion(r.id))
      return { kind: 'exists', updatedAt: versionOf(version) }
    }
    // 人の支出と同じに突き合わせを掛ける(§1.17: 特別扱いしない)。書き込みは同じ tx に入れる(§3.0)
    // 立て替え(支払元が人の財布)は明細データの相手にしない(表 PF の PF7)
    const matching =
      r.payment_method === WALLET
        ? []
        : reconcileStatements(t, w, [on], { expense: { id: -1, occurredOn: on, amount: r.amount, cardCompatible: r.card_compatible === 1, key, version: null } })
    const [, version] = t.run(
      claimNext(r.id, next, at),
      // 後の文は登録の行を書かない(トリガーも無い)ので、ここで読んでも tx の終わりの版と同じ。型の付く位置で受けるため、長さの変わる matching より前に置く
      recurringVersion(r.id),
      insertExpense(
        {
          origin: 'person',
          key,
          receiptId: null,
          feeRow: null,
          recurringId: r.id,
          occurredOn: on,
          storeName: r.name,
          paymentMethod: r.payment_method,
          fromAssetId: r.from_asset_id,
          registeredBy: r.created_by,
        },
        at,
      ),
      insertItem(key, {
        position: 1,
        name: r.name,
        itemCategoryId: r.category_id,
        taxRate: null,
        baseAmount: r.amount,
        amount: r.amount,
        stockItemId: null,
        stockQuantity: null,
      }),
      ...matching,
    )
    return { kind: 'created', updatedAt: versionOf(version) }
  })
}
