// 世帯の対応(秘密の値 HOUSEHOLD_MAP。基盤 §9.3)を作り直す: 世帯ごとの今の DO の書き出し(運用のバケットの backups/<名前>/latest.json)の
// users からメール → 世帯のキーを作る(2 つの世帯に同じメールがあれば止まる)。既定は世帯ごとの人数だけを出す。
// `--put` のときだけ `wrangler secret put HOUSEHOLD_MAP` に標準入力で渡す(秘密の値を入れる = ユーザーに確かめてから。入れるとすぐ出る = 基盤 §9.8)。
// メールは画面にもファイルにも出さない
import { execFileSync } from 'node:child_process'
import { load } from './lib/load.mjs'

const put = process.argv.includes('--put')
const ls = await load('scripts/lib/local-store.ts')
const { emailsOf, householdMap } = await load('scripts/lib/household-map.ts')
const { CURRENT_STORES, HOUSEHOLD_KEYS } = await load('worker/domain/store.ts')
const { unstable_readConfig } = await import('wrangler')
const bucket = unstable_readConfig({ config: './wrangler.jsonc' }).r2_buckets.find((b) => b.binding === 'OPS')?.bucket_name
if (!bucket) throw new Error('運用のバケット(OPS)が wrangler.jsonc に無い')

const byHousehold = []
for (const key of HOUSEHOLD_KEYS) {
  const name = CURRENT_STORES[key]
  const text = execFileSync('npx', ['wrangler', 'r2', 'object', 'get', `${bucket}/backups/${name}/latest.json`, '--remote', '--pipe'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const snap = await ls.parseSnapshotFile(text)
  const emails = emailsOf(snap)
  console.log(`${key}(${name}): ${emails.length} 人・書き出し ${snap.head.exportedAt}`)
  byHousehold.push([key, emails])
}
const map = householdMap(byHousehold)
if (!put) {
  console.log('作れた(--put を付けると wrangler secret put HOUSEHOLD_MAP に渡す)')
} else {
  execFileSync('npx', ['wrangler', 'secret', 'put', 'HOUSEHOLD_MAP'], { input: JSON.stringify(map), stdio: ['pipe', 'inherit', 'inherit'] })
}
