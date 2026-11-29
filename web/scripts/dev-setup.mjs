// 手元の開発の準備(npm run dev:setup): 世帯の今の DO を生まれさせる取り込みファイル(移行を全部当てた空の表。家族の世帯には開発の利用者
// dev@example.com)を手元の運用のバケットに置き、Worker の世帯の対応(HOUSEHOLD_MAP)を .dev.vars に書く(基盤 §9.3・表 IM)。
// 手元の DO が既にあれば、取り込みファイルは読まれない(手元の記録は残る)。DO と同じ器の関数と移行で作る(scripts/lib/local-store.ts)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { load } from './lib/load.mjs'

const DEV_EMAIL = 'dev@example.com'
const ls = await load('scripts/lib/local-store.ts')
const store = await load('worker/db/store.ts')
const { CONTRACT_VERSION } = await load('shared/contract-version.ts')
const { CURRENT_STORES, HOUSEHOLD_KEYS } = await load('worker/domain/store.ts')

const { unstable_readConfig } = await import('wrangler')
const bucket = unstable_readConfig({ config: './wrangler.jsonc' }).r2_buckets.find((b) => b.binding === 'OPS')?.bucket_name
if (!bucket) throw new Error('運用のバケット(OPS)が wrangler.jsonc に無い')
const now = new Date().toISOString()
const dir = mkdtempSync(join(tmpdir(), 'kakeibo-dev-'))
try {
  for (const key of HOUSEHOLD_KEYS) {
    const sqlite = new DatabaseSync(':memory:')
    try {
      ls.inTx(sqlite, (db) => store.ensureInternal(db))
      ls.applyMigrations(sqlite, ls.pendingMigrations([]), now)
      if (key === 'family') ls.inTx(sqlite, (db) => db.query('INSERT INTO users (email, display_name, created_at) VALUES (?, ?, ?)', DEV_EMAIL, '開発', now))
      const body = ls.inTx(sqlite, (db) => store.readSnapshot(db))
      const snap = {
        head: { format: 1, householdKey: key, migrations: body.migrations, sqliteSequence: body.sqliteSequence, source: 'export', codeVersion: CONTRACT_VERSION, exportedAt: now, fingerprint: await store.fingerprintOf(body) },
        schema: body.schema,
        tables: body.tables,
      }
      const file = join(dir, `${CURRENT_STORES[key]}.json`)
      writeFileSync(file, JSON.stringify(store.snapshotSchema.parse(snap)))
      execFileSync('npx', ['wrangler', 'r2', 'object', 'put', `${bucket}/imports/${CURRENT_STORES[key]}.json`, '--local', '--file', file, '--content-type', 'application/json'], { stdio: 'inherit' })
    } finally {
      ls.closeReporting(sqlite, `${key} の手元の取り込みファイルの SQLite`)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// 世帯の対応(本番は wrangler secret。手元は .dev.vars = git に入れない)
const varsFile = '.dev.vars'
// 一重引用符 = dotenv が中身をそのまま読む(二重引用符は \" を戻さない)。HOUSEHOLD_MAP の行だけを置き換えるか足し、ほかの行(空の行を含む)は変えない
const line = `HOUSEHOLD_MAP='${JSON.stringify({ [DEV_EMAIL]: 'family' })}'`
const current = existsSync(varsFile) ? readFileSync(varsFile, 'utf8') : ''
const lines = current === '' ? [] : current.replace(/\n$/, '').split('\n')
const at = lines.findIndex((l) => l.startsWith('HOUSEHOLD_MAP='))
if (at >= 0) lines[at] = line
else lines.push(line)
writeFileSync(varsFile, `${lines.join('\n')}\n`)
console.log('手元の世帯の DO の取り込みファイルを置き、.dev.vars の HOUSEHOLD_MAP を書いた(ほかの行は変えない)')
