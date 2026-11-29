// 世帯の対応を作る計算(基盤 §9.3。scripts/household-map.mjs)
import { describe, expect, it } from 'vitest'
import type { Snapshot } from '../../worker/db/store'
import { emailsOf, householdMap } from './household-map'

const snapWith = (rows: string[]): Snapshot =>
  ({ head: {}, schema: [], tables: [{ name: 'users', columns: ['id', 'email', 'display_name'], rows: rows.map((e, i) => [i + 1, e, 'x']) }] }) as unknown as Snapshot

describe('世帯の対応を作る', () => {
  it('書き出しの users のメールを小文字で集める', () => {
    expect(emailsOf(snapWith(['A@example.com', 'b@example.com']))).toEqual(['a@example.com', 'b@example.com'])
  })
  it('users の表か email の列が無ければ投げる', () => {
    expect(() => emailsOf({ tables: [] } as unknown as Snapshot)).toThrow('users_missing')
    expect(() => emailsOf({ tables: [{ name: 'users', columns: ['id'], rows: [] }] } as unknown as Snapshot)).toThrow('users_email_missing')
  })
  it('世帯ごとのメールから対応を作る', () => {
    expect(householdMap([['family', ['a@example.com', 'b@example.com']], ['mother', ['m@example.com']]])).toEqual({ 'a@example.com': 'family', 'b@example.com': 'family', 'm@example.com': 'mother' })
  })
  it('2 つの世帯に同じメールがあれば作らずに投げる(メールは出さない)', () => {
    let message = ''
    try {
      householdMap([['family', ['a@example.com']], ['mother', ['a@example.com']]])
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toContain('household_map_conflict')
    expect(message).not.toContain('a@example.com')
  })
})
