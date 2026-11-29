// 世帯の一覧(世帯のキー → 毎日の判定の時刻)。正本: docs/設計/基盤.md §9.3・表 DJ
// 世帯の今の DO の名前は worker/domain/store.ts の CURRENT_STORES、ログインした人の世帯は Worker の秘密の値 HOUSEHOLD_MAP(worker/front.ts = 表 HD)
import type { HouseholdKey } from './domain/store'

/**
 * 毎日の判定の時刻(wrangler.jsonc の triggers.crons の 1 つ)。世帯ごとに別の呼び出しにする(1 つの世帯の失敗でほかの世帯を止めない)。
 * 一覧と triggers.crons のずれは test/households.test.ts が落とす
 */
export const HOUSEHOLDS = {
  family: { cron: '0 0 * * *' },
  mother: { cron: '5 0 * * *' },
} as const satisfies Record<HouseholdKey, { cron: string }>

/** 毎日の判定の時刻(controller.cron)の世帯のキー。一覧に無い時刻なら undefined */
export function householdForCron(cron: string): HouseholdKey | undefined {
  return (Object.keys(HOUSEHOLDS) as HouseholdKey[]).find((k) => HOUSEHOLDS[k].cron === cron)
}
