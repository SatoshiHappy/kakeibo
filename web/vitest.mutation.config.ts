// ミューテーションテスト(StrykerJS。stryker.config.json)が走らせる単体テスト(基盤 §8.3 の段 0)。
// Cloudflare のプラグインを入れない Node の設定で、計算だけの関数のテストを走らせる(Stryker は Cloudflare の pool を選べないため)
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/match.test.ts', 'test/distribute.test.ts', 'test/stock.test.ts', 'test/statement-csv.test.ts', 'test/savings-domain.test.ts', 'test/kinds-rules.test.ts'],
    environment: 'node',
  },
})
