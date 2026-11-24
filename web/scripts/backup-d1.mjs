// 本番の D1 のバックアップ(docs/運用/本番の手順.md の「バックアップと戻し方」)。
// 1. `wrangler d1 export --remote` で書き出す(書き出したそのままの形 = *_raw.sql)
// 2. 戻せる順に並べ替える(*.sql)。wrangler の書き出しは表を作った順に「表を作る → その行を入れる」を並べるので、
//    後の移行で別の表を指す列を足した表(expenses → recurring_expenses)は、指す先の表が無いうちに行が入り、
//    D1 に流すと `no such table` で止まる(D1 は外部キーの検査を切れない)。全部の表を先に作り、行を入れ、索引とトリガーを最後に作る。
// 3. 使い捨ての手元の D1 に戻し、書き出しと表ごとの行・定義が同じかを確かめる。違えば 1 で終わる。
// 世帯ごとの D1(基盤 §3.3。wrangler.jsonc の d1_databases)を 1 つずつ、置き場の下の D1 の名前のディレクトリ(例: kakeibo/・kakeibo-mother/)に取る。
// 画像は全部の世帯で置き場の下の r2/ に 1 つ(R2 のバケットが 1 つで、鍵は UUID なので重ならない。落とした鍵は落とし直さない)。1 つの世帯が失敗しても残りの世帯を取る(1 で終わる)。
// 走らせ方: `npm run backup:d1 [置き場]`(既定の置き場 = ~/backups/kakeibo。リポジトリに入れない)
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { unstable_readConfig } from 'wrangler'

const root = new URL('..', import.meta.url).pathname
const baseDir = process.argv[2] ?? join(homedir(), 'backups/kakeibo')
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

/** wrangler.jsonc の D1 の名前(世帯ごとに 1 つ。wrangler の読み方で読む) */
function databaseNames() {
  return unstable_readConfig({ config: join(root, 'wrangler.jsonc') }).d1_databases.map((d) => d.database_name)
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

/** 表ごとの行の指紋と、表・索引・トリガーの定義(D1 と miniflare が持つ _cf_* は除く) */
function fingerprint(db) {
  const objects = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY type, name")
    .all()
  const tables = objects.filter((o) => o.type === 'table').map((o) => o.name)
  const rows = {}
  for (const t of tables) {
    const lines = db
      .prepare(`SELECT * FROM "${t}"`)
      .all()
      .map((r) => JSON.stringify(r, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)))
      .sort()
    rows[t] = { count: lines.length, hash: createHash('sha256').update(lines.join('\n')).digest('hex') }
  }
  const schema = objects.filter((o) => o.sql).map((o) => `${o.type} ${o.name}: ${o.sql}`)
  return { rows, schema }
}

/** 書き出しの receipt_images が指す R2 の画像を落とし、大きさが表の byte_size と合うかを確かめる(既に落とした鍵は落とさない) */
function backupImages(db) {
  const imageDir = join(baseDir, 'r2')
  const images = db.prepare('SELECT r2_key, byte_size FROM receipt_images WHERE stored_at IS NOT NULL ORDER BY id').all()
  let fetched = 0
  for (const { r2_key, byte_size } of images) {
    const file = join(imageDir, r2_key)
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      wrangler(['r2', 'object', 'get', `kakeibo-receipts/${r2_key}`, '--remote', '--file', file])
      chmodSync(file, 0o600)
      fetched += 1
    }
    const size = statSync(file).size
    if (size !== byte_size) {
      console.error(`画像の大きさが表と違う: ${r2_key}(表 ${byte_size} / 落とした ${size})`)
      process.exitCode = 1
    }
  }
  console.log(`画像: ${images.length} 枚(今回 ${fetched} 枚を落とした)・置き場 ${imageDir}`)
}

/** 1 つの D1 を取り、戻せることを確かめ、画像を落とす */
function backupOne(name) {
  const outDir = join(baseDir, name)
  const rawPath = join(outDir, `d1_${stamp}_raw.sql`)
  const restorablePath = join(outDir, `d1_${stamp}.sql`)
  console.log(`\n== ${name} ==`)
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  wrangler(['d1', 'export', name, '--remote', '--output', rawPath, '-y'])
  const raw = readFileSync(rawPath, 'utf8')
  writeFileSync(restorablePath, reorder(raw))
  chmodSync(rawPath, 0o600)
  chmodSync(restorablePath, 0o600)

  // 元: 書き出しそのままを、外部キーの検査を切った SQLite に入れる(並びの問題を避けて、書き出しの中身だけを見る)
  const original = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false })
  original.exec(raw)
  const expected = fingerprint(original)

  // 戻した先: 並べ替えた方を、使い捨ての手元の D1(開発の D1 とは別の置き場)に流す
  const persist = mkdtempSync(join(tmpdir(), 'kakeibo-restore-'))
  try {
    wrangler(['d1', 'execute', name, '--local', '--persist-to', persist, '--file', restorablePath, '-y'])
    const dir = join(persist, 'v3/d1/miniflare-D1DatabaseObject')
    const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')
    if (files.length !== 1) throw new Error(`戻した先の D1 のファイルが 1 つでない: ${files.join(', ')}`)
    const restored = new DatabaseSync(join(dir, files[0]), { readOnly: true })
    const actual = fingerprint(restored)
    restored.close()

    const problems = []
    for (const t of new Set([...Object.keys(expected.rows), ...Object.keys(actual.rows)])) {
      const e = expected.rows[t]
      const a = actual.rows[t]
      if (!e || !a || e.hash !== a.hash) problems.push(`${t}: 書き出し ${e?.count ?? '無し'} 行 / 戻した先 ${a?.count ?? '無し'} 行(中身の指紋が違う)`)
    }
    const eSchema = new Set(expected.schema)
    const aSchema = new Set(actual.schema)
    for (const s of eSchema) if (!aSchema.has(s)) problems.push(`戻した先に無い定義: ${s.slice(0, 100)}`)
    for (const s of aSchema) if (!eSchema.has(s)) problems.push(`書き出しに無い定義: ${s.slice(0, 100)}`)

    for (const [t, r] of Object.entries(expected.rows)) console.log(`${t}\t${r.count} 行`)
    if (problems.length > 0) {
      console.error(`\n戻した先が書き出しと違う(${problems.length} 件):\n${problems.join('\n')}`)
      process.exitCode = 1
      return
    }
    console.log(`\n戻せることを確かめた: ${Object.keys(expected.rows).length} 表・定義 ${expected.schema.length} 個が一致`)
    console.log(`置き場: ${restorablePath}(戻すのはこちら)・${rawPath}(書き出しそのまま)`)
    backupImages(original)
  } finally {
    rmSync(persist, { recursive: true, force: true })
  }
}

function main() {
  mkdirSync(baseDir, { recursive: true, mode: 0o700 })
  for (const name of databaseNames()) {
    try {
      backupOne(name)
    } catch (e) {
      console.error(`${name} の写しを取れなかった: ${e instanceof Error ? e.message : e}`)
      process.exitCode = 1
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main()
