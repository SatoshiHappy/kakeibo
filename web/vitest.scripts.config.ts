// 手元の写しのスクリプトの単体テスト(scripts/**/*.test.ts。node:sqlite を使うので Node で走らせる)。Worker の結合テストは vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scripts/**/*.test.ts'],
    environment: 'node',
  },
})
