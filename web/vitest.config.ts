import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { readFileSync } from 'node:fs'
import { unstable_readConfig } from 'wrangler'
import { defineConfig } from 'vitest/config'

const migrations = await readD1Migrations('./migrations')
// 毎日の判定の時刻(test/households.test.ts が worker/households.ts の一覧と比べる。wrangler の読み方で読む)
const wranglerConfig = unstable_readConfig({ config: './wrangler.jsonc' })
const crons = wranglerConfig.triggers.crons
// DO の宣言(test/household-store.test.ts が固める。名前はデータの宛先 = 基盤 §9.3)
const durableObjects = { durable_objects: wranglerConfig.durable_objects, migrations: wranglerConfig.migrations }
// lint の no-restricted-properties の設定の一覧(test/households.test.ts が、D1 の束縛の禁止が世帯の一覧と同じかを確かめる)
const lintRestrictions = (JSON.parse(readFileSync('./.oxlintrc.json', 'utf8')) as { overrides: { files: string[]; rules: Record<string, unknown> }[] }).overrides
  .filter((o) => o.rules['no-restricted-properties'])
  .map((o) => ({ files: o.files, properties: (o.rules['no-restricted-properties'] as [string, ...{ property: string }[]]).slice(1).map((r) => (r as { property: string }).property) }))

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: { TEST_MIGRATIONS: migrations, TEST_CRONS: crons, TEST_LINT_RESTRICTIONS: lintRestrictions, TEST_DURABLE_OBJECTS: durableObjects },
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
