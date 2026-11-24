// 世帯の一覧と、ログインした人の世帯の引き。正本: docs/設計/基盤.md §3.1(入口の判定の 3〜5 行)・§3.3(世帯ごとの D1)
// env の D1 を読むのはここだけ(口・層・毎日の判定は、ここが選んで渡す D1 だけを使う。lint が env.DB を落とす)
import { all } from './db/run'
import { userByEmail } from './db/users'
import type { Bindings, User } from './types'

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

/**
 * §3.1 の 3〜5 行: 全部の世帯の利用者の表をメールで並列に引き、全部が答えてちょうど 1 つで見つかったときだけその世帯。
 * どれかが答えなければ、見つかった数によらず failed(重なった登録の人が、故障の有無で違う世帯に入らないように)
 */
export async function lookupHousehold(env: Bindings, email: string): Promise<HouseholdLookup> {
  const list = households(env)
  const results = await Promise.allSettled(list.map((h) => all(h.db, userByEmail(email))))
  const failed = results.filter((r) => r.status === 'rejected')
  if (failed.length > 0) {
    for (const r of failed) console.error('household_lookup_failed', r.reason instanceof Error ? r.reason.name : 'unknown')
    return { kind: 'failed' }
  }
  const found = list.flatMap((household, i) => {
    const rows = (results[i] as PromiseFulfilledResult<User[]>).value
    return rows.length > 0 ? [{ household, user: rows[0] }] : []
  })
  if (found.length === 0) return { kind: 'none' }
  if (found.length > 1) {
    console.error('household_conflict', found.map((f) => f.household.name).join(','))
    return { kind: 'conflict' }
  }
  return { kind: 'found', ...found[0] }
}
