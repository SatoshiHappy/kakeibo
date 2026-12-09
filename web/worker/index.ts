import { CURRENT_STORES } from './domain/store'
import { front } from './front'
import { storeStub } from './household-store'
import { householdForCron } from './households'
import { OPS_CRON, runOpsCron } from './ops-cron'
import { writesFrozen, type Bindings } from './types'

// 世帯ごとの SQLite の DO(基盤 §9)。要求は front.ts が世帯の今の DO に渡す
export { HouseholdStore } from './household-store'
// エージェント専用の入口(表 AG)。サービスバインディングからだけ届く
export { AgentEntry } from './agent'

export default {
  // Worker の入口(表 HD)。API の本体は DO の中のアプリ
  fetch: front.fetch,
  // Access と表 HD を通らない入口は、HTTP の口を持たないここだけ
  async scheduled(controller, env, ctx) {
    // 運用の操作(基盤 §9.5 の規則 W)。凍結の間も書き出しは流す(凍結が止める種類は ops-cron.ts が飛ばす = 規則 F)
    if (controller.cron === OPS_CRON) {
      ctx.waitUntil(runOpsCron(env, writesFrozen(env)))
      return
    }
    // 毎日の判定(表 DJ): 時刻の世帯の今の DO の runDaily を呼ぶ(凍結の間も呼ぶ = DO が判定を飛ばして書き出しだけをする)
    const key = householdForCron(controller.cron)
    if (!key) {
      console.error('scheduled_unknown_cron', controller.cron)
      return
    }
    ctx.waitUntil(
      storeStub(env, CURRENT_STORES[key])
        .runDaily(controller.scheduledTime)
        .catch((e: unknown) => {
          // DJ1・DJ2 と、DO が投げた誤り。記録して投げ直す(Cron の失敗として残す。やり直さない)
          console.error('daily_do_failed', key, e instanceof Error ? e.message : 'unknown')
          throw e
        }),
    )
  },
} satisfies ExportedHandler<Bindings>
