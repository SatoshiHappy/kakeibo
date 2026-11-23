// 移行の比べるスクリプト(データと照合 §1.1 の「確かめ」・基盤 §8.4 の E6)。
// `npm run backup:d1` が書き出した本番の写し(.sql)を使い捨ての手元の D1 に戻し、移行の前に数える → まだ当てていない移行を当てる →
// 移行の後に数える、を行い、表ごとの件数・導く値(支出の額・在庫の数・紐づけの数など)が同じで、PRAGMA foreign_key_check が 0 件かを確かめる。
// 走らせ方: `MIGRATE_BACKUP=<書き出した .sql> npm run check:migrate`(本番の写しは家族の記録なので、リポジトリと npm test に入れない)
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rowKeyOf } from '../worker/domain/statement-csv.ts'
import { CHECKS } from './migrate.checks.mjs'

const root = new URL('..', import.meta.url).pathname

function wrangler(args, persist) {
  return execFileSync('npx', ['wrangler', ...args, '--local', '--persist-to', persist], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

function openDb(persist) {
  const dir = join(persist, 'v3/d1/miniflare-D1DatabaseObject')
  const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')
  if (files.length !== 1) throw new Error(`手元の D1 のファイルが 1 つでない: ${files.join(', ')}`)
  return new DatabaseSync(join(dir, files[0]), { readOnly: true })
}

/** 確かめの名前 → 行の並び(JSON の文字にして並べる。順によらず比べる) */
function measure(db, side) {
  const out = {}
  for (const c of CHECKS) out[c.name] = db.prepare(c[side]).all().map((r) => JSON.stringify(Object.values(r))).sort()
  return out
}

function main() {
  const backup = process.env.MIGRATE_BACKUP
  if (!backup) throw new Error('MIGRATE_BACKUP に `npm run backup:d1` が書き出した .sql(_raw でない方)を渡す')
  const persist = mkdtempSync(join(tmpdir(), 'kakeibo-migrate-'))
  try {
    wrangler(['d1', 'execute', 'kakeibo', '--file', backup, '-y'], persist)
    let db = openDb(persist)
    const before = measure(db, 'before')
    // 段 6: 移した行の鍵が取り込みの変換の鍵(rowKeyOf)と同じ文字か(違うと、同じ CSV の取り込み直しで明細データが 2 度入る)
    const expectedKeys = new Map(
      db
        .prepare('SELECT id, billing_month, used_on, merchant, card_user, amount_cell, ordinal FROM card_charges')
        .all()
        .map((r) => [r.id, rowKeyOf(r.billing_month, { occurredOn: r.used_on, description: r.merchant, cardUser: r.card_user, amountCell: r.amount_cell, ordinal: r.ordinal })]),
    )
    // 段 6: 登録者を NULL にする(既にあるデータの書き換え)行の数。0 でなければ本番に当てる前にユーザーに確かめる(基盤 §8.3 の段 6)
    const cleared = db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE origin <> 'person'").get().n
    db.close()
    console.log(wrangler(['d1', 'migrations', 'apply', 'kakeibo'], persist).split('\n').filter((l) => /\.sql/.test(l)).join('\n'))
    db = openDb(persist)
    const after = measure(db, 'after')
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    const keyMismatch = db
      .prepare('SELECT id, row_key FROM statement_rows')
      .all()
      .filter((r) => expectedKeys.get(r.id) !== r.row_key)
    db.close()

    const problems = []
    for (const c of CHECKS) {
      const b = before[c.name]
      const a = after[c.name]
      if (JSON.stringify(b) !== JSON.stringify(a)) problems.push(`${c.name}: 前 ${b.length} 行 / 後 ${a.length} 行で中身が違う\n  前: ${b.slice(0, 5).join(' ')}\n  後: ${a.slice(0, 5).join(' ')}`)
      else console.log(`${c.name}\t${b.length} 行が同じ`)
    }
    if (keyMismatch.length > 0)
      problems.push(`行の鍵が取り込みの変換と違う: ${keyMismatch.length} 行 ${JSON.stringify(keyMismatch.slice(0, 3))}`)
    else console.log(`行の鍵\t${expectedKeys.size} 行が取り込みの変換(rowKeyOf)と同じ`)
    console.log(`登録者を NULL にする行(未登録の支出・手数料の支出)\t${cleared} 行${cleared > 0 ? '(本番に当てる前にユーザーに確かめる)' : ''}`)
    if (fk.length > 0) problems.push(`PRAGMA foreign_key_check: ${fk.length} 件 ${JSON.stringify(fk.slice(0, 5))}`)
    else console.log('PRAGMA foreign_key_check\t0 件')
    if (problems.length > 0) {
      console.error(`\n移行の前後が違う(${problems.length} 件):\n${problems.join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`\n移行の前後が同じことを確かめた: ${CHECKS.length} 個の確かめ`)
  } finally {
    rmSync(persist, { recursive: true, force: true })
  }
}

main()
