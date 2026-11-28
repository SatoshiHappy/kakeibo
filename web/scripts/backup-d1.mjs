// 本番の D1 のバックアップ(docs/運用/本番の手順.md の「バックアップと戻し方」)。
// 1. `wrangler d1 export --remote` で書き出す(書き出したそのままの形 = *_raw.sql)
// 2. 戻せる順に並べ替える(*.sql)。wrangler の書き出しは表を作った順に「表を作る → その行を入れる」を並べるので、
//    後の移行で別の表を指す列を足した表(expenses → recurring_expenses)は、指す先の表が無いうちに行が入り、
//    D1 に流すと `no such table` で止まる(D1 は外部キーの検査を切れない)。全部の表を先に作り、行を入れ、索引とトリガーを最後に作る。
// 3. 使い捨ての手元の D1 に戻し、書き出しと表ごとの行・定義が同じかを確かめる。
// 世帯ごとの D1(基盤 §3.3。wrangler.jsonc の d1_databases)を 1 つずつ、置き場の下の D1 の名前のディレクトリ(例: kakeibo/・kakeibo-mother/)に取る。
// 画像は全部の世帯で置き場の下の r2/ に 1 つ(R2 のバケットが 1 つで、鍵は UUID なので重ならない)。
// 4. 写しを世帯の DO の取り込みファイル(source = d1_copy。基盤 §9.5)にも直して置き(d1copy_*.json)、DO と同じ取り込みで手元の SQLite に戻せて、行と定義が書き出しと同じかを確かめる。
// 走らせ方: `npm run backup:d1 [置き場]`(既定の置き場 = ~/backups/kakeibo。リポジトリに入れない)
//
// 世帯の DO の写し(`npm run backup:do [DO の名前…]`。既定 = 今の DO の名前の全部 = worker/domain/store.ts の CURRENT_STORES・置き場は BACKUP_DIR か既定):
// 運用のバケットの backups/<名前>/latest.json を落とし(do_*.json)、形と指紋を確かめ、戻せる順の .sql(do_*.sql)に直して手元の SQLite に戻して指紋を比べ、
// DO と同じ取り込みでも戻せることを確かめ、画像を落とす。書き出しの時刻の鮮度を確かめる(毎日の書き出しが止まったことに気づく道。2 日・5 分 = 基盤 §9.5)。
// 手順の並びと、手順が落ちた時の扱い(failed_ の名前・終わりの状態)は D1 の道も DO の道も基盤の表 BK(scripts/lib/steps.ts)。
// 手元の写しの関数は scripts/lib/local-store.ts(DO と同じ器の関数を使う)
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { unstable_readConfig } from 'wrangler'
import { load } from './lib/load.mjs'

// 手順の並び・失敗の扱い(基盤の表 BK)
const { closeReporting, failedNames, mirrorImages, need, runSteps, uniqueNames, withDb } = await load('scripts/lib/steps.ts')
const ls = await load('scripts/lib/local-store.ts')

// 家族の記録の写しは、この機械のほかの利用者に読ませない(書いた後の chmod までの間も = wrangler が落とすファイルを含む)
process.umask(0o077)

const root = new URL('..', import.meta.url).pathname
const doMode = process.argv[2] === '--do'
const baseDir = (doMode ? process.env.BACKUP_DIR : process.argv[2]) ?? join(homedir(), 'backups/kakeibo')
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

const config = () => unstable_readConfig({ config: join(root, 'wrangler.jsonc') })

/** wrangler.jsonc の D1(世帯ごとに 1 つ。wrangler の読み方で読む)の名前と束縛 */
function databases() {
  return config().d1_databases.map((d) => ({ name: d.database_name, binding: d.binding }))
}

/** 運用のバケットの名前(束縛 OPS) */
function opsBucket() {
  const b = config().r2_buckets.find((x) => x.binding === 'OPS')
  if (!b?.bucket_name) throw new Error('wrangler.jsonc に運用のバケット(束縛 OPS)が無い')
  return b.bucket_name
}

function wrangler(args) {
  return execFileSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

/** 書き出しの文を、表 → 行 → 索引・トリガーの順に並べ替える(同じ組の中は元の順) */
export function reorder(sql) {
  const groups = { pragma: [], table: [], data: [], late: [] }
  const kindOf = (line) => {
    if (line.startsWith('PRAGMA ')) return 'pragma'
    if (line.startsWith('CREATE TABLE ')) return 'table'
    if (line.startsWith('INSERT INTO ') || line.startsWith('DELETE FROM ')) return 'data'
    if (/^CREATE (UNIQUE INDEX|INDEX|TRIGGER|VIEW) /.test(line)) return 'late'
    return null
  }
  let current = null
  for (const line of sql.split('\n')) {
    const kind = kindOf(line)
    if (kind) {
      current = [line]
      groups[kind].push(current)
    } else if (current) {
      current.push(line)
    } else if (line.trim() !== '') {
      throw new Error(`書き出しの先頭に知らない文がある: ${line.slice(0, 80)}`)
    }
  }
  return [...groups.pragma, ...groups.table, ...groups.data, ...groups.late].map((c) => c.join('\n')).join('\n') + '\n'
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

/** 1 つの D1 を取り、戻せることを確かめ、DO の取り込みファイルに直し、画像を落とす */
async function backupOne({ name, binding }, households) {
  const outDir = join(baseDir, name)
  const paths = { raw: join(outDir, `d1_${stamp}_raw.sql`), restorable: join(outDir, `d1_${stamp}.sql`), copy: join(outDir, `d1copy_${stamp}.json`) }
  await failedNames(Object.values(paths), () => backupOneSteps({ name, binding }, households, outDir, paths))
}

async function backupOneSteps({ name, binding }, households, outDir, { raw: rawPath, restorable: restorablePath, copy: copyPath }) {
  const household = households[binding]
  if (!household) throw new Error(`世帯の一覧(worker/households.ts)に無い D1 の束縛: ${binding}`)
  console.log(`\n== ${name} ==`)
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  chmodSync(outDir, 0o700) // 前からある置き場も
  wrangler(['d1', 'export', name, '--remote', '--output', rawPath, '-y'])
  const raw = readFileSync(rawPath, 'utf8')
  console.log(`置き場: ${rawPath}(書き出しそのまま)`)
  const now = new Date().toISOString()
  // 元: 書き出しそのままを、外部キーの検査を切った SQLite に入れる(並びの問題を避けて、書き出しの中身だけを見る)
  let original = null
  let expected = null
  let restorable = null
  let copied = null
  let snap = null
  try {
    const failed = await runSteps(name, [
      [
        '書き出しを読む',
        () => {
          // 読み終えてから結果に置く(途中で落ちた半端な中身を後ろの手順に渡さない)
          const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false })
          try {
            db.exec(raw)
            expected = ls.contentDigest(db)
          } catch (e) {
            closeReporting(db, name)
            throw e
          }
          original = db
          for (const [t, r] of Object.entries(expected.rows)) console.log(`${t}\t${r.count} 行`)
          return `${Object.keys(expected.rows).length} 表`
        },
      ],
      [
        '戻せる順の .sql を作る',
        () => {
          need(original, '書き出しを読む') // 読めない書き出しから戻すファイルを作らない
          writeFileSync(restorablePath, reorder(raw))
          restorable = restorablePath
          return `${restorablePath}(戻すのはこちら)`
        },
      ],
      ['画像', () => backupImages(need(original, '書き出しを読む').prepare('SELECT r2_key, byte_size FROM receipt_images WHERE stored_at IS NOT NULL ORDER BY id').all()), 'image'],
      [
        '戻せる順の .sql を手元の D1 に戻す',
        async () => {
          const want = need(expected, '書き出しを読む')
          const file = need(restorable, '戻せる順の .sql を作る')
          // 使い捨ての手元の D1(開発の D1 とは別の置き場)に流す
          const persist = mkdtempSync(join(tmpdir(), 'kakeibo-restore-'))
          try {
            wrangler(['d1', 'execute', name, '--local', '--persist-to', persist, '--file', file, '-y'])
            const dir = join(persist, 'v3/d1/miniflare-D1DatabaseObject')
            const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')
            if (files.length !== 1) throw new Error(`戻した先の D1 のファイルが 1 つでない: ${files.join(', ')}`)
            const problems = await withDb(
              () => new DatabaseSync(join(dir, files[0]), { readOnly: true }),
              (restored) => ls.digestDifferences(want, ls.contentDigest(restored), '書き出し', '戻した先'),
              name,
            )
            if (problems.length > 0) throw new Error(`戻した先が書き出しと違う(${problems.length} 件):\n${problems.join('\n')}`)
            return `${Object.keys(want.rows).length} 表・定義 ${want.schema.length} 個が一致`
          } finally {
            rmSync(persist, { recursive: true, force: true })
          }
        },
      ],
      [
        '取り込みファイルを作る',
        async () => {
          need(original, '書き出しを読む') // 読めない書き出しから取り込みファイルを作らない
          writeFileSync(copyPath, JSON.stringify(await ls.d1CopySnapshot(raw, household.name, now)))
          copied = copyPath
          return copyPath
        },
      ],
      [
        '取り込みファイルを読む',
        async () => {
          // 確かめるのは置いたファイル(DO と同じに読む = 形と指紋)
          const s = await ls.parseSnapshotFile(readFileSync(need(copied, '取り込みファイルを作る'), 'utf8'))
          snap = s
          return `移行 ${s.head.migrations.length} 個・指紋 ${s.head.fingerprint.slice(0, 12)}`
        },
      ],
      [
        '取り込みファイルを戻して書き出しと比べる',
        () =>
          withDb(
            () => ls.openSnapshot(need(snap, '取り込みファイルを読む'), now),
            (opened) => {
              // d1_migrations と器の表のほかが書き出しと同じ
              const problems = ls.digestDifferences(
                ls.contentDigest(need(original, '書き出しを読む'), ls.isD1Only),
                ls.contentDigest(opened, (n) => ls.INTERNAL_TABLES.includes(n)),
                '書き出し',
                '取り込みファイル',
              )
              if (problems.length > 0) throw new Error(`取り込みファイルが書き出しと違う(${problems.length} 件):\n${problems.join('\n')}`)
              return '行と定義が書き出しと同じ'
            },
            name,
          ),
      ],
      doImportStep(name, () => snap, '取り込みファイルを読む', household.name, now),
    ])
    return failed
  } finally {
    closeReporting(original, name) // 手順の結果は変えない(表 BK の注)
  }
}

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
  if (doMode) {
    const { CURRENT_STORES } = await load('worker/domain/store.ts')
    const names = uniqueNames(process.argv.length > 3 ? process.argv.slice(3) : Object.values(CURRENT_STORES))
    const bucket = opsBucket() // 準備(表 BK の注: 設定が壊れていれば、どの世帯も取らずに 1)
    for (const name of names) {
      try {
        await backupStore(name, bucket)
      } catch (e) {
        console.error(`${name} の写しを取れなかった: ${e instanceof Error ? e.message : e}`)
        process.exitCode = 1
      }
    }
    return
  }
  const { HOUSEHOLDS } = await load('worker/households.ts')
  for (const db of databases()) {
    try {
      await backupOne(db, HOUSEHOLDS)
    } catch (e) {
      console.error(`${db.name} の写しを取れなかった: ${e instanceof Error ? e.message : e}`)
      process.exitCode = 1
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
