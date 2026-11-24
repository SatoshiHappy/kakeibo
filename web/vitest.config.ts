import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { unstable_readConfig } from 'wrangler'
import { defineConfig } from 'vitest/config'

const migrations = await readD1Migrations('./migrations')
// 毎日の判定の時刻(test/households.test.ts が worker/households.ts の一覧と比べる。wrangler の読み方で読む)
const crons = unstable_readConfig({ config: './wrangler.jsonc' }).triggers.crons

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: { TEST_MIGRATIONS: migrations, TEST_CRONS: crons },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/apply-migrations.ts'],
    // 結合テストは HTTP と D1 の往復を何度も含み、重いときに既定の 5 秒を超える(時間切れで別のテストが落ちていた)
    testTimeout: 20_000,
  },
})
