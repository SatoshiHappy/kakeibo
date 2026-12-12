import { CURRENT_STORES } from './domain/store'
import { front } from './front'
import { storeStub } from './household-store'
import { householdForTime } from './households'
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
    if (controller.cron !== OPS_CRON) {
      console.error('scheduled_unknown_cron', controller.cron)
      return
    }
    // 運用の操作(基盤 §9.5 の規則 W)。凍結の間も書き出しは流す(凍結が止める種類は ops-cron.ts が飛ばす = 規則 F)
    ctx.waitUntil(runOpsCron(env, writesFrozen(env)))
    // 毎日の判定(表 DJ): 回の予定の時刻が世帯の毎日の判定の時刻なら、その世帯の今の DO の runDaily も呼ぶ(凍結の間も呼ぶ = DO が判定を飛ばして書き出しだけをする)。
    // 同じ DO の運用の操作と重なったら、書き出しは先に始めた方だけ(DJ3・DJ6・DJ9・表 OW の OW10)
    const key = householdForTime(controller.scheduledTime)
    if (!key) return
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
