// 世帯の一覧と、ログインした人の世帯の引き。正本: docs/設計/基盤.md §3.1(入口の判定の 3〜5 行)・§3.3(世帯ごとの D1)
// env の D1 を読むのはここだけ(口・層・毎日の判定は、ここが選んで渡す D1 だけを使う。lint が env.DB を落とす)
import { all } from './db/run'
import { userByEmail } from './db/users'
import type { Bindings, User } from './types'
import { must } from '../shared/must'

/** wrangler.jsonc の D1 の束縛の名前 */
type D1Binding = { [K in keyof Bindings]-?: Bindings[K] extends D1Database ? K : never }[keyof Bindings]

/**
 * 世帯の一覧(束縛 → 世帯の名前と毎日の判定の時刻)。wrangler の D1 の束縛と過不足があれば型が落とす。
 * name は記録にだけ使う。cron は wrangler.jsonc の triggers.crons の 1 つ(世帯ごとに別の呼び出しにする:
 * D1 を呼べるのは Worker の 1 回の呼び出しで 50 回まで = 無料の枠。毎月決まった支出の上限 MAX_TOTAL_PER_RUN は 1 つの世帯の分。ずれは test/households.test.ts が落とす)
 */
export const HOUSEHOLDS = {
  DB: { name: 'family', cron: '0 0 * * *' },
  DB_MOTHER: { name: 'mother', cron: '5 0 * * *' },
} as const satisfies Record<D1Binding, { name: string; cron: string }>

export type Household = { name: string; cron: string; db: D1Database }

/** 全部の世帯 */
export function households(env: Bindings): Household[] {
  return (Object.keys(HOUSEHOLDS) as D1Binding[]).map((binding) => ({ ...HOUSEHOLDS[binding], db: env[binding] }))
}

/** 毎日の判定の時刻(controller.cron)の世帯。一覧に無い時刻なら undefined */
export function householdForCron(env: Bindings, cron: string): Household | undefined {
  return households(env).find((h) => h.cron === cron)
}

export type HouseholdLookup =
  | { kind: 'found'; household: Household; user: User }
  | { kind: 'none' } // 4 行
  | { kind: 'conflict' } // 5 行
  | { kind: 'failed' } // 3 行

/** 世帯の D1 の引きを待つ上限。答えないで止まる D1 も 3 行(500)にする(待ち続けると全部の世帯の要求が Worker の上限まで止まる) */
export const LOOKUP_WAIT_MS = 3000

/** 世帯の D1 が LOOKUP_WAIT_MS までに答えなかった */
class LookupTimeout extends Error {}

/** p が ms までに終わらなければ LookupTimeout で終える */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LookupTimeout()), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** 記録に残す誤りの種類(上限切れ = timeout。ほかは誤りの名前) */
function failureKind(reason: unknown) {
  if (reason instanceof LookupTimeout) return 'timeout'
  return reason instanceof Error ? reason.name : 'unknown'
}

/**
 * §3.1 の 3〜5 行: 全部の世帯の利用者の表をメールで並列に引き、全部が答えてちょうど 1 つで見つかったときだけその世帯。
 * どれかが答えなければ(誤り・LOOKUP_WAIT_MS までに答えない)、見つかった数によらず failed(重なった登録の人が、故障の有無で違う世帯に入らないように)
 */
export async function lookupHousehold(env: Bindings, email: string): Promise<HouseholdLookup> {
  const list = households(env)
  const results = await Promise.allSettled(list.map((h) => within(all(h.db, userByEmail(email)), LOOKUP_WAIT_MS)))
  const found: { household: Household; user: User }[] = []
  let failed = false
  results.forEach((r, i) => {
    const household = must(list[i], 'allSettled は渡した数だけ結果を返す')
    if (r.status === 'rejected') {
      // どの世帯の D1 を直すかが分かるように、世帯の名前と誤りの種類を残す(中身は出さない)
      console.error('household_lookup_failed', household.name, failureKind(r.reason))
      failed = true
    } else {
      const [user] = r.value
      if (user) found.push({ household, user })
    }
  })
  if (failed) return { kind: 'failed' }
  const [only, ...more] = found
  if (!only) return { kind: 'none' }
  if (more.length > 0) {
    console.error('household_conflict', found.map((f) => f.household.name).join(','))
    return { kind: 'conflict' }
  }
  return { kind: 'found', ...only }
}
