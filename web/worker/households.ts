// 世帯の一覧(世帯のキー → 毎日の判定の時刻)。正本: docs/設計/基盤.md §9.3・表 DJ
// 世帯の今の DO の名前は worker/domain/store.ts の CURRENT_STORES、ログインした人の世帯は Worker の秘密の値 HOUSEHOLD_MAP(worker/front.ts = 表 HD)
import type { HouseholdKey } from './domain/store'

/**
 * 毎日の判定の時刻(UTC の「時:分」)。Cron は運用の操作の 1 つ(OPS_CRON)だけで、その回の予定の時刻(controller.scheduledTime)がこの時刻の世帯を回す
 * (Workers Free の Cron はアカウントで 5 つまで = 2026-12-13 利用者の決定で 1 つにまとめた)。世帯ごとに別の時刻にする(1 つの世帯の失敗でほかの世帯を止めない)。
 * OPS_CRON が回る分であること・時刻が重ならないことは test/households.test.ts が落とす
 */
export const HOUSEHOLDS = {
  family: { dailyAtUtc: '00:03' },
  mother: { dailyAtUtc: '00:13' },
} as const satisfies Record<HouseholdKey, { dailyAtUtc: string }>

/** Cron の回の予定の時刻(ミリ秒)の世帯のキー。毎日の判定の時刻でなければ undefined(秒は見ない) */
export function householdForTime(scheduledTime: number): HouseholdKey | undefined {
  const at = new Date(scheduledTime).toISOString().slice(11, 16)
  return (Object.keys(HOUSEHOLDS) as HouseholdKey[]).find((k) => HOUSEHOLDS[k].dailyAtUtc === at)
}
