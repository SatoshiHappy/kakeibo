// ミューテーションテスト(StrykerJS。stryker.config.json)が走らせる単体テスト(基盤 §8.3 の段 0)。
// Cloudflare のプラグインを入れない Node の設定で、画面の単体テスト(vitest.web.config.ts)と、test/ の D1 を使わないテスト(名前が *.unit.test.ts)を走らせる
// (Stryker は Cloudflare の pool を選べないため)。配列は mergeConfig が足し合わせる
import { defineConfig, mergeConfig } from 'vitest/config'
import web from './vitest.web.config.ts'

export default mergeConfig(web, defineConfig({ test: { include: ['test/**/*.unit.test.ts'] } }))
