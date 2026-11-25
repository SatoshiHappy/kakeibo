// 毎月決まった支出を作る(Cron Trigger。正本: docs/設計/データと照合.md §1.17・表 Q)
import { WALLET } from './domain/paidFrom'
import { insertExpense, isDuplicateEntryRequest } from './db/entries'
import { insertItem } from './db/items'
import { dueRecurring, type DueRecurringRow as Row } from './db/reads/recurring'
import { claimNext, isRefusedNext, recurringVersion, refuseUnclaimedNext } from './db/recurring_entries'
import { isStaleAutoLink } from './db/statement_rows'
import { all, run } from './db/run'
import { reconcileStatements } from './domain/reconcile'
import { SERVER_KEY } from '../shared/server-keys'
import { addMonths, jstDate, nowIso } from './time'
import type { Bindings } from './types'

/** 月 `YYYY-MM` の day 日。その月に無い日は月末 */
export function dateIn(month: string, day: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`
}

/** 次の月の day 日(作った後に next_on を進める先) */
export function nextAfter(date: string, day: number): string {
  return dateIn(addMonths(date.slice(0, 7), 1), day)
}

/** 登録した日(today)以後で最初の day 日(next_on の初めの値) */
export function firstOn(today: string, day: number): string {
  const here = dateIn(today.slice(0, 7), day)
  return here >= today ? here : nextAfter(today, day)
}

/** 1 回の判定で作る支出の数の上限(全部の登録で合わせて)。1 つ作るのに D1 を 3 回呼ぶので、Worker の 1 回の呼び出しの上限(無料の 50 回)と在庫の通知の分を残す */
export const MAX_TOTAL_PER_RUN = 10

export type RecurringRun = { created: number; skipped: number; failed: number }

/** 表 Q: 止めていない登録の next_on が今日(日本時間)以前なら作る(Q1)。今日より後(Q2)・止めた(Q3)は作らない。
 * 作り切れなかった分(上限)は次の日の判定で続ける */
export async function runRecurring(env: Bindings, db: D1Database, now: Date): Promise<RecurringRun> {
  const today = jstDate(now)
  const results = await all(db, dueRecurring(today))
  const out: RecurringRun = { created: 0, skipped: 0, failed: 0 }
  // 日付の古い順に 1 つずつ作る(上限に当たっても、1 つの登録だけが進み続けない)。上限は試した回数で数える(D1 の呼び出しの上限のため)
  const queue = results.map((r) => ({ r, on: r.next_on, updatedAt: r.updated_at }))
  for (let tries = 0; tries < MAX_TOTAL_PER_RUN; tries++) {
    const live = queue.filter((q) => q.on <= today)
    if (live.length === 0) break
    const q = live.reduce((a, b) => (b.on < a.on || (b.on === a.on && b.r.id < a.r.id) ? b : a))
    let result: CreateResult
    try {
      result = await createOne(env, db, q.r, q, now)
    } catch (e) {
      // 1 つの登録の失敗で、ほかの登録と在庫の通知を止めない。batch ごと戻るので next_on も進んでいない(次の日にやり直す)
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

/** batch の最後に読んだ登録の版(登録は消さないので、いつも 1 行ある) */
function versionOf(rows: unknown): string {
  const [row] = rows as { updated_at: string }[]
  if (!row) throw new Error('recurring: 登録の版が読めない')
  return row.updated_at
}

/** 1 つ作る。1 つの batch で、先に next_on を進め(読んだ時の next_on・updated_at・止めていないときだけ)、
 * この batch が進めたときだけ支出を作る(進めていなければ refuseUnclaimedNext が updated_at を NULL にして batch ごと失敗させる = 何も書かない)。
 * その日の支出がもうある(UNIQUE)ときは作り直さず、next_on だけを進める */
export async function createOne(env: Bindings, db: D1Database, r: Row, cur: { on: string; updatedAt: string }, now: Date): Promise<CreateResult> {
  const { on } = cur
  const next = nextAfter(on, r.day_of_month)
  const key = `${SERVER_KEY.recurring}${r.id}-${on}`
  const at = nowIso(now)
  const claim = claimNext(r.id, cur, next, at)
  // 人の支出と同じに突き合わせを掛ける(§1.17: 特別扱いしない)。書き込みは同じ batch に入れる(§3.0)
  // 立て替え(支払元が人の財布)は明細データの相手にしない(表 PF の PF7)
  const matching =
    r.payment_method === WALLET
      ? []
      : await reconcileStatements(db, env, [on], { expense: { id: -1, occurredOn: on, amount: r.amount, cardCompatible: r.card_compatible === 1, key, version: null } })
  try {
    const written = await run(
      db,
      claim,
      // claim の直後に置く(changes() = 直前の claim が進めた行の数。同じ batch = 同じ接続の続き)。同じ時刻の判定が 2 回走っても、進めた方だけが作る
      refuseUnclaimedNext(r.id),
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
      // 進めた版(同じ秒なら 1 秒進む)を読み、次の月の claim に渡す(判定の時刻を渡すと、追いつく 2 回目以後が版の違いで断られる)
      recurringVersion(r.id),
    )
    return { kind: 'created', updatedAt: versionOf(written.at(-1)) }
  } catch (e) {
    // 読んだ後に直された・止められた・ほかの判定が進めた、か、自動の紐づけが読んだ後の変化で断られた(表 VR の VR23。毎日の判定はやり直さず次の日に読み直す)
    if (isRefusedNext(e) || isStaleAutoLink(e)) return { kind: 'changed' }
    if (isDuplicateEntryRequest(e)) {
      // その日の支出がもうある(次に作る日を作った日に戻した・同時に走った)。作り直さず進める(止まらない)
      const [res, version] = await run(db, claim, recurringVersion(r.id))
      return res.changes === 1 ? { kind: 'exists', updatedAt: versionOf(version) } : { kind: 'changed' }
    }
    throw e
  }
}
