import { app } from './app'
import { runStockAlerts } from './notify'
import { runRecurring } from './recurring'
import { householdForCron, type Household } from './households'
import { OPS_CRON, runOpsCron } from './ops-cron'
import { writesFrozen, type Bindings } from './types'

// 世帯ごとの SQLite の DO(基盤 §9。S2.5b まで本番の要求は D1 のまま = ここからは誰も呼ばない)
export { HouseholdStore } from './household-store'

export default {
  fetch: app.fetch,
  // 毎日の判定(Cron Trigger。世帯ごと)。毎月決まった支出を作る(データと照合の表 Q)のと在庫の通知の判定(基盤 §7)を、互いに独立に並べて走らせる。
  // Access と §3.1 の判定を通らない入口は、HTTP の口を持たないここだけ
  async scheduled(controller, env, ctx) {
    // 運用の操作(基盤 §9.5 の規則 W)。凍結の間も書き出しは流す(凍結が止める種類は ops-cron.ts が飛ばす = 規則 F)
    if (controller.cron === OPS_CRON) {
      ctx.waitUntil(runOpsCron(env, writesFrozen(env)))
      return
    }
    // 本番の表を移す間は何もしない(止めた日の繰り返し入力は次の回に作られ、在庫の通知も alerted_at が NULL のまま次の回に送られる。基盤 §8.3 の段 6)
    if (writesFrozen(env)) return
    const now = new Date(controller.scheduledTime)
    // 世帯ごとに別の時刻に呼ばれる(1 つの世帯の失敗でほかの世帯を止めない・D1 の呼び出しの上限を世帯ごとにする。基盤 §3.3)
    const h = householdForCron(env, controller.cron)
    if (!h) {
      console.error('scheduled_unknown_cron', controller.cron)
      return
    }
    ctx.waitUntil(runDaily(env, h, now))
  },
} satisfies ExportedHandler<Bindings>

/** 1 つの世帯の毎日の判定。互いの失敗で止めない(在庫の通知は毎月決まった支出の失敗に関わらず送る) */
async function runDaily(env: Bindings, h: Household, now: Date) {
  const rs = await Promise.allSettled([runRecurring(env, h.db, now), runStockAlerts(env, h.db, now)])
  for (const r of rs) if (r.status === 'rejected') console.error('scheduled job failed', h.name, r.reason)
}
