// 行の schema を本番の写しで確かめる(scripts/rows.check.ts。基盤 §8.1)。Node で走らせ、npm test には入れない
import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['scripts/rows.check.ts'], environment: 'node' } })
