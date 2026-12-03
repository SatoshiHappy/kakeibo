// 移行の比べるスクリプト(データと照合 §1.1 の「確かめ」・基盤 §8.4 の E6)。
// backup が書き出した本番の写しを手元の SQLite に DO と同じ取り込みで戻し(scripts/lib/local-store.ts)、確かめの一覧(scripts/lib/migrate-checks.ts)の移行の前に数える →
// その移行を当てる(前の残りの移行は先に当て、一覧に無い後の移行が残る写しは比べずに止める)→ 数え直す、を行い、表ごとの行・導く値(支出の額・紐づけの数など)が同じで、PRAGMA foreign_key_check が 0 件かを確かめる(比べの本体は scripts/lib/migrate-compare.ts)。
// 走らせ方: `MIGRATE_BACKUP=<写しの .json(D1 の写しの .sql も可)> npm run check:migrate`(本番の写しは家族の記録なので、リポジトリと npm test に入れない)
import { readFileSync } from 'node:fs'
import { load } from './lib/load.mjs'

async function main() {
  const backup = process.env.MIGRATE_BACKUP?.replace(/^~/, process.env.HOME ?? '~')
  if (!backup) throw new Error('MIGRATE_BACKUP に写し(backup の取り込みファイル・書き出しの .json か、D1 の写しの .sql)を渡す')
  const ls = await load('scripts/lib/local-store.ts')
  const { compareMigration } = await load('scripts/lib/migrate-compare.ts')
  const list = await load('scripts/lib/migrate-checks.ts')
  const now = new Date().toISOString()
  const text = readFileSync(backup, 'utf8')
  // 写しは DO と同じ取り込みで戻し、残りの移行も DO と同じ関数で 1 ファイル 1 トランザクションで当てる(基盤 §9.5)
  const snap = backup.endsWith('.json') ? await ls.parseSnapshotFile(text) : await ls.d1CopySnapshot(text, 'check', now)
  const pending = ls.pendingMigrations(snap.head.migrations)
  const db = await ls.openSnapshot(snap, now)
  try {
    const result = compareMigration(db, pending, now, list)
    if ('stopped' in result) {
      console.error(result.stopped)
      process.exitCode = 1
      return
    }
    for (const l of result.lines) console.log(l)
    if (result.problems.length > 0) {
      console.error(`\n移行の前後が違う(${result.problems.length} 件):\n${result.problems.join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`\n移行の前後が同じことを確かめた: ${result.count} 個の確かめ`)
  } finally {
    ls.closeReporting(db, '移行の確かめの SQLite')
  }
}

await main()
