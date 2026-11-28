// 移行の比べるスクリプト(データと照合 §1.1 の「確かめ」・基盤 §8.4 の E6)。
// backup が書き出した本番の写しを手元の SQLite に DO と同じ取り込みで戻し(scripts/lib/local-store.ts)、移行の前に数える → まだ当てていない移行を当てる →
// 移行の後に数える、を行い、表ごとの件数・導く値(支出の額・在庫の数・紐づけの数など)が同じで、PRAGMA foreign_key_check が 0 件かを確かめる。
// 走らせ方: `MIGRATE_BACKUP=<写しの .json(D1 の写しの .sql も可)> npm run check:migrate`(本番の写しは家族の記録なので、リポジトリと npm test に入れない)
import { readFileSync } from 'node:fs'
import { checks, EXTRA, MIGRATION } from './migrate.checks.mjs'
import { load } from './lib/load.mjs'

/** 確かめの名前 → 行の並び(JSON の文字にして並べる。順によらず比べる) */
function measure(db, side, list) {
  const out = {}
  for (const c of list) out[c.name] = (typeof c[side] === 'function' ? c[side](db) : db.prepare(c[side]).all()).map((r) => JSON.stringify(Object.values(r))).sort()
  return out
}

async function main() {
  const backup = process.env.MIGRATE_BACKUP?.replace(/^~/, process.env.HOME ?? '~')
  if (!backup) throw new Error('MIGRATE_BACKUP に写し(backup の取り込みファイル・書き出しの .json か、D1 の写しの .sql)を渡す')
  const ls = await load('scripts/lib/local-store.ts')
  const now = new Date().toISOString()
  const text = readFileSync(backup, 'utf8')
  // 写しは DO と同じ取り込みで戻し、残りの移行も DO と同じ関数で 1 ファイル 1 トランザクションで当てる(基盤 §9.5)
  const snap = backup.endsWith('.json') ? await ls.parseSnapshotFile(text) : await ls.d1CopySnapshot(text, 'check', now)
  const pending = ls.pendingMigrations(snap.head.migrations)
  if (!pending.some((m) => m.name === MIGRATION)) {
    console.error(`確かめの一覧(scripts/migrate.checks.mjs)は移行 ${MIGRATION} のもので、写しは当て済み(残りの移行: ${pending.map((m) => m.name).join(', ') || '無し'})。足す移行に合わせて一覧を書き直す`)
    process.exitCode = 1
    return
  }
  const CHECKS = checks(ls.INTERNAL_TABLES)
  const db = await ls.openSnapshot(snap, now)
  try {
    const before = measure(db, 'before', CHECKS)
    const remembered = EXTRA.before(db)
    ls.applyMigrations(db, pending, now)
    console.log(`当てた移行: ${pending.map((m) => m.name).join(', ') || '無し'}`)
    const after = measure(db, 'after', CHECKS)
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    const extra = EXTRA.after(db, remembered)

    const problems = []
    for (const c of CHECKS) {
      const b = before[c.name]
      const a = after[c.name]
      if (JSON.stringify(b) !== JSON.stringify(a)) problems.push(`${c.name}: 前 ${b.length} 行 / 後 ${a.length} 行で中身が違う\n  前: ${b.slice(0, 5).join(' ')}\n  後: ${a.slice(0, 5).join(' ')}`)
      else console.log(`${c.name}\t${b.length} 行が同じ`)
    }
    problems.push(...extra.problems)
    for (const l of extra.lines) console.log(l)
    if (fk.length > 0) problems.push(`PRAGMA foreign_key_check: ${fk.length} 件 ${JSON.stringify(fk.slice(0, 5))}`)
    else console.log('PRAGMA foreign_key_check\t0 件')
    if (problems.length > 0) {
      console.error(`\n移行の前後が違う(${problems.length} 件):\n${problems.join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`\n移行の前後が同じことを確かめた: ${CHECKS.length} 個の確かめ`)
  } finally {
    ls.closeReporting(db, '移行の確かめの SQLite')
  }
}

await main()
