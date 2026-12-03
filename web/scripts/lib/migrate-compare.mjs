// 移行の前後の比べ(scripts/migrate.check.mjs が本番の写しに、scripts/lib/migrate-compare.test.ts が合成の写しに使う)。
// 確かめの一覧(scripts/migrate.checks.mjs)の対象の移行 MIGRATION より前の残りの移行を先に当ててから数え(前の移行の変化を比べに混ぜない)、
// MIGRATION だけを当てて数え直し(後の移行は当てない = 後の移行の変化も混ぜない。後の移行が残っていれば誤りにする = 1 版に 1 つずつ出し、その移行の一覧で確かめる)、確かめごとの行の並び・PRAGMA foreign_key_check・移行ごとの確かめ(EXTRA)を返す。

/** 確かめの名前 → 行の並び(JSON の文字にして並べる。順によらず比べる) */
function measure(db, side, list) {
  const out = {}
  for (const c of list) out[c.name] = (typeof c[side] === 'function' ? c[side](db) : db.prepare(c[side]).all()).map((r) => JSON.stringify(Object.values(r))).sort()
  return out
}

/**
 * ls = scripts/lib/local-store.ts(INTERNAL_TABLES・applyMigrations)、db = 写しを開いた SQLite、pending = まだ当てていない移行、list = 確かめの一覧のモジュール。
 * 対象の移行が pending に無ければ { stopped } を返し、何も当てない
 */
export function compareMigration(ls, db, pending, now, list) {
  const at = pending.findIndex((m) => m.name === list.MIGRATION)
  if (at < 0) return { stopped: `確かめの一覧は移行 ${list.MIGRATION} のもので、写しは当て済み(残りの移行: ${pending.map((m) => m.name).join(', ') || '無し'})。足す移行に合わせて一覧を書き直す` }
  const earlier = pending.slice(0, at)
  const target = pending.slice(at, at + 1)
  const later = pending.slice(at + 1)
  ls.applyMigrations(db, earlier, now)
  const checks = list.checks(ls.INTERNAL_TABLES)
  const before = measure(db, 'before', checks)
  const remembered = list.EXTRA.before(db)
  ls.applyMigrations(db, target, now)
  const after = measure(db, 'after', checks)
  const fk = db.prepare('PRAGMA foreign_key_check').all()
  const extra = list.EXTRA.after(db, remembered)

  const lines = [`先に当てた移行: ${earlier.map((m) => m.name).join(', ') || '無し'}`, `比べた移行: ${list.MIGRATION}`, `当てずに残した後の移行: ${later.map((m) => m.name).join(', ') || '無し'}`]
  const problems = []
  for (const c of checks) {
    const b = before[c.name]
    const a = after[c.name]
    if (JSON.stringify(b) !== JSON.stringify(a)) problems.push(`${c.name}: 前 ${b.length} 行 / 後 ${a.length} 行で中身が違う\n  前: ${b.slice(0, 5).join(' ')}\n  後: ${a.slice(0, 5).join(' ')}`)
    else lines.push(`${c.name}\t${b.length} 行が同じ`)
  }
  problems.push(...extra.problems)
  // 一覧は 1 つの移行だけを確かめる。後の移行が残っていれば、それを確かめずに成功で終えない(表を作り直す移行は 1 版に 1 つずつ出す)
  if (later.length > 0) problems.push(`対象より後の移行を確かめていない: ${later.map((m) => m.name).join(', ')}(1 版に 1 つずつ出し、その移行の一覧で確かめる)`)
  lines.push(...extra.lines)
  if (fk.length > 0) problems.push(`PRAGMA foreign_key_check: ${fk.length} 件 ${JSON.stringify(fk.slice(0, 5))}`)
  else lines.push('PRAGMA foreign_key_check\t0 件')
  return { lines, problems, count: checks.length }
}
