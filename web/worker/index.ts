import { app } from './app'
import { runStockAlerts } from './notify'
import { runRecurring } from './recurring'
import { writesFrozen, type Bindings } from './types'

export default {
  fetch: app.fetch,
  // 毎日の判定(Cron Trigger)。毎月決まった支出を作り(データと照合の表 Q)、その後に在庫の通知を判定する(基盤 §7)。
  // Access と §3.1 の判定を通らない入口は、HTTP の口を持たないここだけ
  async scheduled(controller, env, ctx) {
    // 本番の表を移す間は何もしない(止めた日の繰り返し入力は次の回に作られ、在庫の通知も alerted_at が NULL のまま次の回に送られる。基盤 §8.3 の段 6)
    if (writesFrozen(env)) return
    const now = new Date(controller.scheduledTime)
    // 互いの失敗で止めない(在庫の通知は毎月決まった支出の失敗に関わらず送る)
    ctx.waitUntil(
      Promise.allSettled([runRecurring(env, env.DB, now), runStockAlerts(env, env.DB, now)]).then((rs) => {
        for (const r of rs) if (r.status === 'rejected') console.error('scheduled job failed', r.reason)
      }),
    )
  },
} satisfies ExportedHandler<Bindings>
