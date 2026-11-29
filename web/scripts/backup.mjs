// 本番の世帯の DO の写し(docs/運用/本番の手順.md の「バックアップと戻し方」)。
// 走らせ方: `npm run backup:do [DO の名前…]`(既定 = 今の DO の名前の全部 = worker/domain/store.ts の CURRENT_STORES。置き場は BACKUP_DIR か既定の ~/backups/kakeibo = リポジトリに入れない)。
// 運用のバケットの backups/<名前>/latest.json を落とし(do_*.json)、形と指紋を確かめ、戻せる順の .sql(do_*.sql)に直して手元の SQLite に戻して指紋を比べ、
// DO と同じ取り込みでも戻せることを確かめ、画像を落とす(置き場の下の r2/。R2 のバケットが 1 つで、鍵は UUID なので世帯で重ならない)。
// 書き出しの時刻の鮮度を確かめる(毎日の書き出しが止まったことに気づく道。2 日・5 分 = 基盤 §9.5)。
// 手順の並びと、手順が落ちた時の扱い(failed_ の名前・終わりの状態)は基盤の表 BK(scripts/lib/steps.ts)。手元の写しの関数は scripts/lib/local-store.ts(DO と同じ器の関数を使う)。
// 切り替え(基盤 §9.7)の前の D1 の道(`backup:d1`)は 2026-11-30 に外した(D1 は切り替えの後に誰も書いていないことを確かめた = 指紋 F0 のまま)
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { unstable_readConfig } from 'wrangler'
import { load } from './lib/load.mjs'

// 手順の並び・失敗の扱い(基盤の表 BK)
const { failedNames, mirrorImages, need, runSteps, uniqueNames, withDb } = await load('scripts/lib/steps.ts')
const ls = await load('scripts/lib/local-store.ts')

// 家族の記録の写しは、この機械のほかの利用者に読ませない(書いた後の chmod までの間も = wrangler が落とすファイルを含む)
process.umask(0o077)

const root = new URL('..', import.meta.url).pathname
const baseDir = process.env.BACKUP_DIR ?? join(homedir(), 'backups/kakeibo')
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

const config = () => unstable_readConfig({ config: join(root, 'wrangler.jsonc') })

/** 運用のバケットの名前(束縛 OPS) */
function opsBucket() {
  const b = config().r2_buckets.find((x) => x.binding === 'OPS')
  if (!b?.bucket_name) throw new Error('wrangler.jsonc に運用のバケット(束縛 OPS)が無い')
  return b.bucket_name
}

function wrangler(args) {
  return execFileSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

/** 写しの画像を置き場の下の r2/ に落とす(表 BK の BK7。手元の写しの関数 = scripts/lib/steps.ts の mirrorImages) */
function backupImages(images) {
  return mirrorImages(images, join(baseDir, 'r2'), (key, file) => {
    wrangler(['r2', 'object', 'get', `kakeibo-receipts/${key}`, '--remote', '--file', file])
    chmodSync(file, 0o600)
  })
}

/** 本番の DO が起きるときと同じ取り込み(世帯のキー・移行の一覧の確かめ → 取り込み・残りの移行・外部キーの確かめを 1 つの tx)を通る */
const doImportStep = (name, snap, readLabel, key, now) => [
  'DO と同じ取り込み',
  () => {
    const s = need(snap(), readLabel)
    return withDb(
      () => ls.openAsStore(s, key, now),
      () => `通る(移行 ${s.head.migrations.length} 個・指紋 ${s.head.fingerprint.slice(0, 12)})`,
      name,
    )
  },
]

/** 1 つの DO の最新の書き出しを落とし、鮮度・形と指紋・画像・戻せること・DO と同じ取り込みを確かめる */
async function backupStore(name, bucket) {
  const outDir = join(baseDir, name)
  const paths = { json: join(outDir, `do_${stamp}.json`), sql: join(outDir, `do_${stamp}.sql`) }
  await failedNames(Object.values(paths), () => backupStoreSteps(name, bucket, outDir, paths))
}

async function backupStoreSteps(name, bucket, outDir, { json: jsonPath, sql: sqlPath }) {
  const parsed = ls.parseStoreName(name)
  if (!parsed) throw new Error(`DO の名前でない: ${name}`)
  console.log(`\n== ${name} ==`)
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  chmodSync(outDir, 0o700) // 前からある置き場も
  wrangler(['r2', 'object', 'get', `${bucket}/backups/${name}/latest.json`, '--remote', '--file', jsonPath])
  console.log(`置き場: ${jsonPath}(書き出しそのまま = DO の取り込みファイルにもなる)`)
  const text = readFileSync(jsonPath, 'utf8')
  const now = new Date().toISOString()
  let snap = null
  const failed = await runSteps(name, [
    [
      // 毎日の書き出しが止まったことに気づく道。形の確かめより先に、時刻だけを読む(形が壊れていても止まったことは出す)
      '鮮度',
      () => {
        const at = JSON.parse(text)?.head?.exportedAt
        if (typeof at !== 'string' || ls.isStale(at, now)) throw new Error(`書き出しが 2 日より古いか、5 分より先の時刻か、時刻が無い(${at})。毎日の書き出しが止まっているか、時刻が壊れている`)
        return at
      },
    ],
    [
      '書き出しを読む',
      async () => {
        const s = await ls.parseSnapshotFile(text)
        if (s.head.source !== 'export') throw new Error(`書き出しでない(出どころ ${s.head.source})`)
        snap = s
        for (const t of s.tables) console.log(`${t.name}\t${t.rows.length} 行`)
        return `${s.tables.length} 表・定義 ${s.schema.length} 個・移行 ${s.head.migrations.length} 個・指紋 ${s.head.fingerprint.slice(0, 12)}`
      },
    ],
    ['画像', () => backupImages(ls.imagesOf(need(snap, '書き出しを読む'))), 'image'],
    [
      '戻せる順の .sql を作って手元の SQLite に戻す',
      async () => {
        const s = need(snap, '書き出しを読む')
        writeFileSync(sqlPath, ls.snapshotSql(s))
        await ls.checkSnapshotSql(readFileSync(sqlPath, 'utf8'), s) // 確かめるのは置いたファイル
        return `同じ指紋(${sqlPath})`
      },
    ],
    [
      '書き出しを手元の SQLite に取り込む',
      () =>
        withDb(
          () => ls.openSnapshot(need(snap, '書き出しを読む'), now),
          () => '同じ指紋',
          name,
        ),
    ],
    doImportStep(name, () => snap, '書き出しを読む', parsed.key, now),
  ])
  return failed
}

async function main() {
  mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  chmodSync(baseDir, 0o700)
  const { CURRENT_STORES } = await load('worker/domain/store.ts')
  const names = uniqueNames(process.argv.length > 2 ? process.argv.slice(2) : Object.values(CURRENT_STORES))
  const bucket = opsBucket() // 準備(表 BK の注: 設定が壊れていれば、どの世帯も取らずに 1)
  for (const name of names) {
    try {
      await backupStore(name, bucket)
    } catch (e) {
      console.error(`${name} の写しを取れなかった: ${e instanceof Error ? e.message : e}`)
      process.exitCode = 1
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
