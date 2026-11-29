// 世帯の対応(秘密の値 HOUSEHOLD_MAP。基盤 §9.3)を作り直す: 世帯ごとの今の DO の書き出し(運用のバケットの backups/<名前>/latest.json)の
// users からメール → 世帯のキーを作る(2 つの世帯に同じメールがあれば止まる。書き出しの世帯のキーが違えば止まる)。
// 人を足した api の操作の後に走らせる(その結果の後の書き出しが成功していれば latest.json はそれ以後 = 本番の手順)。既定は世帯ごとの人数だけを出す。
// `--put` のときだけ `wrangler secret put HOUSEHOLD_MAP` に標準入力で渡す(秘密の値を入れる = ユーザーに確かめてから。入れるとすぐ出る = 基盤 §9.8)。
// メールは画面にもファイルにも出さない
import { execFileSync } from 'node:child_process'
import { load } from './lib/load.mjs'

const put = process.argv.includes('--put')
// --from-imports: 書き出しの代わりに取り込みファイル(imports/<名前>.json)を読む。切り替え(基盤 §9.7)で、DO を起こす前に対応を入れておくため
const fromImports = process.argv.includes('--from-imports')
const ls = await load('scripts/lib/local-store.ts')
const { emailsOf, householdMap } = await load('scripts/lib/household-map.ts')
const { CURRENT_STORES, HOUSEHOLD_KEYS } = await load('worker/domain/store.ts')
const { unstable_readConfig } = await import('wrangler')
const bucket = unstable_readConfig({ config: './wrangler.jsonc' }).r2_buckets.find((b) => b.binding === 'OPS')?.bucket_name
if (!bucket) throw new Error('運用のバケット(OPS)が wrangler.jsonc に無い')

/**
 * 書き出しを読む。誤りの文に中身を載せない(家族の記録とメールを含む。wrangler の標準出力・JSON の誤りの文は中身の頭を含みうる =
 * DO の取り込みが import_invalid の名前だけを出すのと同じ)
 */
async function readLatest(name) {
  const key = fromImports ? `imports/${name}.json` : `backups/${name}/latest.json`
  let text
  try {
    text = execFileSync('npx', ['wrangler', 'r2', 'object', 'get', `${bucket}/${key}`, '--remote', '--pipe'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    throw new Error(`latest_get_failed: ${key}(終わりの番号 ${e.status})`)
  }
  try {
    return await ls.parseSnapshotFile(text)
  } catch {
    throw new Error(`latest_invalid: ${key} が読めない`)
  }
}

const byHousehold = []
for (const key of HOUSEHOLD_KEYS) {
  const name = CURRENT_STORES[key]
  const snap = await readLatest(name)
  if (snap.head.householdKey !== key) throw new Error(`household_key_mismatch: ${name} の書き出しの世帯のキーが ${key} でない`)
  const emails = emailsOf(snap)
  console.log(`${key}(${name}): ${emails.length} 人・${snap.head.source} ${snap.head.exportedAt}`)
  byHousehold.push([key, emails])
}
const map = householdMap(byHousehold)
if (!put) {
  console.log('作れた(--put を付けると wrangler secret put HOUSEHOLD_MAP に渡す)')
} else {
  execFileSync('npx', ['wrangler', 'secret', 'put', 'HOUSEHOLD_MAP'], { input: JSON.stringify(map), stdio: ['pipe', 'inherit', 'inherit'] })
}
