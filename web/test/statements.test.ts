/// <reference types="vite/client" />
// 文の検査(基盤 §8.1): 層(worker/db/)に置いた全部の定数の文を、移行を当てた D1 にコンパイルさせ、表・列の名前と値の数の誤りを落とす。
// 手元の D1(miniflare)で測るので、本番の D1 との版の違いは拾わない(基盤 §8.1 の代償)
import { describe, expect, it } from 'vitest'
import { AMOUNT_BY_BURDEN_SQL, AMOUNT_BY_CATEGORY_SQL, AMOUNT_OF_KINDS_SQL, AMOUNT_SQL, COUNTED_SQL, DIFF_SQL, FREE_STATEMENT_ROW_SQL, UNREGISTERED_EXPENSE_OF_ROW_SQL } from '../worker/db/parts'
import { allStatements } from '../worker/db/run'
import { insertItem } from '../worker/db/items'
import { explainError, queryPlan } from './db'

// 層のファイルを全部読み込む(文はモジュールを読み込んだ時に登録される)
const modules = import.meta.glob('../worker/db/**/*.ts', { eager: true })

describe('文の検査', () => {
  it('検査が効く: 表・列の名前の誤りと値の数の誤りを落とす', async () => {
    expect(await explainError('SELECT nope FROM item_categories')).toContain('no such column')
    expect(await explainError('SELECT id FROM nope')).toContain('no such table')
    expect(await explainError('UPDATE entries SET updated_at = ? WHERE id = ?')).toBeNull()
    expect(await explainError("SELECT id FROM item_categories WHERE name = '?'")).toContain('Wrong number of parameter bindings')
  })

  it('層の全部の文が移行を当てた D1 でコンパイルできる', async () => {
    expect(Object.keys(modules).length).toBeGreaterThan(20)
    const statements = allStatements()
    expect(statements.length).toBeGreaterThan(100)
    const failures: { sql: string; error: string }[] = []
    for (const sql of statements) {
      const error = await explainError(sql)
      if (error) failures.push({ sql, error })
    }
    expect(failures).toEqual([])
  })

  // 基盤 §8.4 の E3: 商品の額を足すのは額の部品(AMOUNT_SQL・AMOUNT_BY_CATEGORY_SQL・AMOUNT_BY_BURDEN_SQL・AMOUNT_OF_KINDS_SQL・COUNTED_SQL)だけ。
  // 部品を除いた文に、商品の表の名前と、引数に amount を含む SUM( か TOTAL( が両方残れば落とす(明細データの額の足し算も含めて広めに落とし、当たれば部品に寄せる)。
  // 列の名前を変えて足す・集計を使わず足すなどの形は拾わない(規約とレビューで守る)
  /** SUM( か TOTAL( の引数(括弧の対応を数えて切り出す) */
  const aggregateArgs = (sql: string) =>
    [...sql.matchAll(/\b(?:SUM|TOTAL)\s*\(/gi)].map((m) => {
      let depth = 1
      let i = m.index + m[0].length
      for (; i < sql.length && depth > 0; i++) depth += sql[i] === '(' ? 1 : sql[i] === ')' ? -1 : 0
      return sql.slice(m.index + m[0].length, i - 1)
    })
  const sumsItemAmount = (sql: string) => {
    const rest = [AMOUNT_SQL, AMOUNT_BY_CATEGORY_SQL, AMOUNT_BY_BURDEN_SQL, AMOUNT_OF_KINDS_SQL, COUNTED_SQL].reduce((t, part) => t.replaceAll(part, ''), sql)
    return /\bitems\b/i.test(rest) && aggregateArgs(rest).some((arg) => /\bamount\b/i.test(arg))
  }

  it('E3 の検査が効く: 部品の外で商品の額を足す文を見つけ、部品を使う文は通す', () => {
    for (const bad of [
      'SELECT SUM(i.amount) FROM items i JOIN expenses e ON e.id = i.expense_id',
      'SELECT SUM(i.amount) FROM expenses e, items i WHERE i.expense_id = e.id',
      'SELECT TOTAL(i.amount) FROM items i',
      'SELECT SUM(i.amount * 1) FROM items i',
      'SELECT SUM(COALESCE(i.amount, 0)) FROM items i',
      'SELECT SUM(CASE WHEN i.amount > 0 THEN i.amount END) FROM items i',
      'SELECT SUM(x.amount) FROM (SELECT * FROM items) x',
    ])
      expect(sumsItemAmount(bad), bad).toBe(true)
    expect(sumsItemAmount(`SELECT ${AMOUNT_SQL} FROM expenses e`)).toBe(false)
    expect(sumsItemAmount(`SELECT ${AMOUNT_BY_CATEGORY_SQL} FROM (SELECT DISTINCT expense_id, category_id FROM items) n`)).toBe(false)
    expect(sumsItemAmount(`SELECT SUM(n.amount) FROM ${COUNTED_SQL} n`)).toBe(false)
    expect(sumsItemAmount(`SELECT ${AMOUNT_OF_KINDS_SQL} FROM entries e`)).toBe(false)
  })

  it('E3: 層の文が商品の額を足すのは額の部品(支出の額とその内訳・数える額)だけ', () => {
    expect(allStatements().filter(sumsItemAmount)).toEqual([])
  })

  // 棚卸し C-1: 突き合わせの「自由な明細データ」「未登録の支出の id」「明細データとの差」を書くのは部品(FREE_STATEMENT_ROW_SQL・UNREGISTERED_EXPENSE_OF_ROW_SQL・DIFF_SQL)だけ。
  // 部品を除いた文に、紐づいていない行の条件(entry_id IS NULL と entry_origin IN の OR。どちらの順でも)・未登録の支出の行から支出の id を取る CASE・
  // 明細データの額の和(SUM か TOTAL の amount を statement_rows から)が残れば落とす。JS での引き直しは拾わない(規約とレビューで守る)
  const C = String.raw`(\w+\.)?`
  const MATCH_RULE_COPIES = [
    new RegExp(String.raw`${C}entry_id\s+IS\s+NULL\s+OR\s+${C}entry_origin\s+IN`, 'i'),
    new RegExp(String.raw`${C}entry_origin\s+IN\s*\([^)]*\)\s+OR\s+${C}entry_id\s+IS\s+NULL`, 'i'),
    new RegExp(String.raw`CASE\s+WHEN\s+${C}entry_origin\s+IN\s*\([^)]*\)\s+THEN\s+${C}entry_id`, 'i'),
    new RegExp(String.raw`(SUM|TOTAL)\(\s*${C}amount\s*\)\s+FROM\s+statement_rows`, 'i'),
  ]
  const definesMatchRule = (sql: string) => {
    const rest = [FREE_STATEMENT_ROW_SQL, UNREGISTERED_EXPENSE_OF_ROW_SQL, DIFF_SQL].reduce((t, part) => t.replaceAll(part, ''), sql)
    return MATCH_RULE_COPIES.some((re) => re.test(rest))
  }

  it('C-1 の検査が効く: 部品の外で自由な明細データ・明細データとの差を書く文を見つけ、部品を使う文は通す', () => {
    for (const bad of [
      "SELECT id FROM statement_rows WHERE entry_id IS NULL OR entry_origin IN ('statement_purchase')",
      "SELECT id FROM statement_rows ch WHERE (ch.entry_id IS NULL OR ch.entry_origin IN ('statement_purchase'))",
      'SELECT (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - 1 FROM entries e',
      'SELECT (SELECT SUM(c.amount) FROM statement_rows c WHERE c.entry_id = e.id) FROM entries e',
      "SELECT id FROM statement_rows x WHERE x.entry_origin IN ('statement_purchase') OR x.entry_id IS NULL",
      "SELECT CASE WHEN x.entry_origin IN ('statement_purchase') THEN x.entry_id END FROM statement_rows x",
      'SELECT (SELECT TOTAL(amount) FROM statement_rows WHERE entry_id = e.id) FROM entries e',
    ])
      expect(definesMatchRule(bad), bad).toBe(true)
    expect(definesMatchRule(`SELECT ${UNREGISTERED_EXPENSE_OF_ROW_SQL} FROM statement_rows sr WHERE ${FREE_STATEMENT_ROW_SQL}`)).toBe(false)
    expect(definesMatchRule(`SELECT ${DIFF_SQL} FROM entries e`)).toBe(false)
  })

  it('C-1: DB のレイヤーの文が自由な明細データ・明細データとの差を書くのは部品だけ', () => {
    expect(allStatements().filter(definesMatchRule)).toEqual([])
  })

  it('商品を入れる文(手数料の商品カテゴリの推定を含む)は商品の表を全部読まない(支出の索引で引く)', async () => {
    const { sql } = insertItem('k', { position: 1, name: null, itemCategoryId: null, taxRate: null, baseAmount: 1, amount: 1, burden: null, burdenUserId: null })
    const plan = await queryPlan(sql)
    expect(plan.some((d) => d.includes('SEARCH items'))).toBe(true)
    expect(plan.filter((d) => /^SCAN items\b/.test(d))).toEqual([])
  })
})
