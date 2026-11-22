// 決済方法(payment_methods)。正本: docs/設計/データと照合.md §1.5

const LABELS = 'SELECT code, label FROM payment_methods ORDER BY sort_order'

/** 選べる決済方法(code・label)の並び */
export async function listMethodLabels(db: D1Database) {
  const { results } = await db.prepare(LABELS).all<{ code: string; label: string }>()
  return results
}

/** listMethodLabels と同じ文。batch に入れる */
export function methodLabelsStmt(db: D1Database) {
  return db.prepare(LABELS)
}

/** 一覧の画面の決済方法(金融機関の明細が来るか付き)。batch に入れる */
export function methodsWithStatementExpectedStmt(db: D1Database) {
  return db.prepare('SELECT code, label, statement_expected FROM payment_methods ORDER BY sort_order')
}

/** 確かめて保存の画面の決済方法(カードと合うか付き)。batch に入れる */
export function methodsWithCardCompatibleStmt(db: D1Database) {
  return db.prepare('SELECT code, label, card_compatible FROM payment_methods ORDER BY sort_order')
}

/** その決済方法のカードと合うか(card_compatible)。無ければ null */
export async function cardCompatibleOf(db: D1Database, code: string) {
  return db.prepare('SELECT card_compatible FROM payment_methods WHERE code = ?').bind(code).first<{ card_compatible: number }>()
}

/** その決済方法があるか(あれば 1 行)。batch に入れる */
export function methodExistsStmt(db: D1Database, code: string) {
  return db.prepare('SELECT 1 AS ok FROM payment_methods WHERE code = ?').bind(code)
}
