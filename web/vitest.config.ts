import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { unstable_readConfig } from 'wrangler'
import { defineConfig } from 'vitest/config'

// Cron の宣言(test/households.test.ts が運用の操作の 1 つだけであることを確かめる。wrangler の読み方で読む)
const wranglerConfig = unstable_readConfig({ config: './wrangler.jsonc' })
const crons = wranglerConfig.triggers.crons
if (!crons) throw new Error('wrangler.jsonc に毎日の判定の時刻(triggers.crons)が無い')
// DO の宣言(test/household-store.test.ts が固める。名前はデータの宛先 = 基盤 §9.3)
const durableObjects = { durable_objects: wranglerConfig.durable_objects, migrations: wranglerConfig.migrations }

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // AGENT_EMAILS = エージェント専用の入口で通すメールの一覧(作り物。表 AG。test/agent-entry.test.ts が名前つきの入口の配線を通す)
        bindings: { TEST_CRONS: crons, TEST_DURABLE_OBJECTS: durableObjects, AGENT_EMAILS: 'alice@example.com' },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/apply-migrations.ts'],
    // 結合テストは HTTP と DO の往復を何度も含み、重いときに既定の 5 秒を超える(時間切れで別のテストが落ちていた)。
    // 準備(beforeEach)もファイルの最初の 1 回は DO を起こすので、全部を並べて走らせると既定の 10 秒を超える(2026-12-18 households の HD9 が 10.5 秒)
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
