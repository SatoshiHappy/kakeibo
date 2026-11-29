// 世帯の今の DO を取り込みから生まれさせる(表 IM: まっさらな DO は取り込みファイルからだけ生まれる)。行の無いファイル(blank)なので、
// 最初の呼び出しで移行を全部当てる(本番の移行と同じ関数 = 基盤 §9.4)。テストのファイルごとに置き直す(DO が既にあればファイルは読まれない)
import { env } from 'cloudflare:test'
import { CURRENT_STORES, HOUSEHOLD_KEYS } from '../worker/domain/store'

await Promise.all(
  HOUSEHOLD_KEYS.map((key) =>
    env.OPS.put(
      `imports/${CURRENT_STORES[key]}.json`,
      JSON.stringify({ head: { format: 1, householdKey: key, migrations: [], sqliteSequence: [], source: 'blank', codeVersion: 'test', exportedAt: '2026-11-28T00:00:00.000Z', fingerprint: '' }, schema: [], tables: [] }),
    ),
  ),
)
