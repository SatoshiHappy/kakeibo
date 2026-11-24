import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { households } from '../worker/households'
import type { Bindings } from '../worker/types'

// 全部の世帯の D1 に当てる(基盤 §3.3。本番も全部の世帯に当ててから出す)
const testEnv = env as unknown as Bindings & { TEST_MIGRATIONS: D1Migration[] }
await Promise.all(households(testEnv).map((h) => applyD1Migrations(h.db, testEnv.TEST_MIGRATIONS)))
