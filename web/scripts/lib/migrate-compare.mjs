// 移行の前後の比べ(scripts/migrate.check.mjs が本番の写しに、scripts/lib/migrate-compare.test.ts が合成の写しに使う)。
// 確かめの一覧(scripts/migrate.checks.mjs)の MIGRATIONS = 一緒に確かめる続きの移行(テーブルの作り直しの「作って写す」と「古いテーブルを落とす」の組など)より前の残りの移行を先に当ててから数え
// (前の移行の変化を比べに混ぜない)、MIGRATIONS を当てて数え直し、確かめごとの行の並び・PRAGMA foreign_key_check・移行ごとの確かめ(EXTRA)を返す。

/** 確かめの名前 → 行の並び(JSON の文字にして並べる。順によらず比べる) */
function measure(db, side, list) {
  const out = {}
  for (const c of list) out[c.name] = (typeof c[side] === 'function' ? c[side](db) : db.prepare(c[side]).all()).map((r) => JSON.stringify(Object.values(r))).sort()
  return out
}

/**
 * ls = scripts/lib/local-store.ts(INTERNAL_TABLES・applyMigrations)、db = 写しを開いた SQLite、pending = まだ当てていない移行、list = 確かめの一覧のモジュール。
 * 比べられない写し(一覧の移行を当て済み・一覧の移行が pending の中で続いていない・一覧より後の移行が残る = 確かめない移行を通さない)は { stopped } を返し、何も当てない
 */
export function compareMigration(ls, db, pending, now, list) {
  const names = list.MIGRATIONS
  const at = pending.findIndex((m) => m.name === names[0])
  const remaining = pending.map((m) => m.name).join(', ') || '無し'
  if (names.length === 0) return { stopped: '確かめの一覧の MIGRATIONS が空。確かめる移行を書く' }
  const missing = names.filter((n) => !pending.some((m) => m.name === n))
  if (missing.length > 0) return { stopped: `一覧の移行のうち ${missing.join(', ')} が写しの残りの移行に無い(当て済みか、移行のファイルが無い。残りの移行: ${remaining})。写しか一覧を確かめる` }
  const earlier = pending.slice(0, at)
  const target = pending.slice(at, at + names.length)
  const later = pending.slice(at + names.length)
  if (target.map((m) => m.name).join(',') !== names.join(',')) return { stopped: `一覧の移行 ${names.join(', ')} が写しの残りの移行(${remaining})の中で続いていない。一覧を書き直す` }
  if (later.length > 0) return { stopped: `一覧が確かめない後の移行が残る: ${later.map((m) => m.name).join(', ')}。同じバージョンで出すなら一覧の MIGRATIONS に足して一緒に確かめる` }
  ls.applyMigrations(db, earlier, now)
  const checks = list.checks(ls.INTERNAL_TABLES)
  const before = measure(db, 'before', checks)
  const remembered = list.EXTRA.before(db)
  ls.applyMigrations(db, target, now)
  const after = measure(db, 'after', checks)
  const fk = db.prepare('PRAGMA foreign_key_check').all()
  const extra = list.EXTRA.after(db, remembered)

  const lines = [`先に当てた移行: ${earlier.map((m) => m.name).join(', ') || '無し'}`, `比べた移行: ${names.join(', ')}`]
  const problems = []
  for (const c of checks) {
    const b = before[c.name]
    const a = after[c.name]
    if (JSON.stringify(b) !== JSON.stringify(a)) problems.push(`${c.name}: 前 ${b.length} 行 / 後 ${a.length} 行で中身が違う\n  前: ${b.slice(0, 5).join(' ')}\n  後: ${a.slice(0, 5).join(' ')}`)
    else lines.push(`${c.name}\t${b.length} 行が同じ`)
  }
  problems.push(...extra.problems)
  lines.push(...extra.lines)
  if (fk.length > 0) problems.push(`PRAGMA foreign_key_check: ${fk.length} 件 ${JSON.stringify(fk.slice(0, 5))}`)
  else lines.push('PRAGMA foreign_key_check\t0 件')
  return { lines, problems, count: checks.length }
}
