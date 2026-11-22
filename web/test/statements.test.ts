/// <reference types="vite/client" />
// 文の検査(基盤 §8.1): 層(worker/db/)に置いた全部の定数の文を、移行を当てた D1 にコンパイルさせ、表・列の名前と値の数の誤りを落とす。
// 手元の D1(miniflare)で測るので、本番の D1 との版の違いは拾わない(基盤 §8.1 の代償)
import { describe, expect, it } from 'vitest'
import { AMOUNT_SQL, COUNTED_SQL } from '../worker/db/parts'
import { allStatements } from '../worker/db/run'
import { explainError } from './db'

// 層のファイルを全部読み込む(文はモジュールを読み込んだ時に登録される)
const modules = import.meta.glob('../worker/db/**/*.ts', { eager: true })

describe('文の検査', () => {
  it('検査が効く: 表・列の名前の誤りと値の数の誤りを落とす', async () => {
    expect(await explainError('SELECT nope FROM categories')).toContain('no such column')
    expect(await explainError('SELECT id FROM nope')).toContain('no such table')
    expect(await explainError('UPDATE expenses SET updated_at = ? WHERE id = ?')).toBeNull()
    expect(await explainError("SELECT id FROM categories WHERE name = '?'")).toContain('Wrong number of parameter bindings')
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

  // 基盤 §8.4 の E3: 商品の額を足すのは「支出の額」(AMOUNT_SQL)と「数える額」(COUNTED_SQL)の部品だけ。部品を除いた文に、商品の表を読む FROM・JOIN と額の SUM( が残れば落とす
  const sumsItemAmount = (sql: string) => {
    const rest = sql.replaceAll(AMOUNT_SQL, '').replaceAll(COUNTED_SQL, '')
    return /\b(FROM|JOIN)\s+items\b/i.test(rest) && /SUM\(\s*(\w+\.)?amount\s*\)/i.test(rest)
  }

  it('E3 の検査が効く: 部品の外で商品の額を足す文を見つけ、部品を使う文は通す', () => {
    expect(sumsItemAmount('SELECT SUM(i.amount) FROM items i JOIN expenses e ON e.id = i.expense_id')).toBe(true)
    expect(sumsItemAmount(`SELECT ${AMOUNT_SQL} FROM expenses e`)).toBe(false)
    expect(sumsItemAmount(`SELECT SUM(n.amount) FROM ${COUNTED_SQL} n`)).toBe(false)
  })

  it('E3: 層の文が商品の額を足すのは「支出の額」と「数える額」の部品だけ', () => {
    expect(allStatements().filter(sumsItemAmount)).toEqual([])
  })
})
