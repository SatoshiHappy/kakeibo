// 表 M 費目の種類ごとの扱い(shared/kinds.ts)
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { KIND_CODES, KIND_RULES, kindRule, kindsWith } from '../shared/kinds'

describe('表 M 費目の種類ごとの扱い', () => {
  it('M1: variable は毎月変わる支出に数える', () => {
    expect(KIND_RULES.variable).toEqual({ label: '毎月変わる', monthly: true, fixedLine: false, extraColumn: false, totalsOrder: 2 })
  })
  it('M2: fixed は固定費の 1 行に入れる', () => {
    expect(KIND_RULES.fixed).toEqual({ label: '固定費', monthly: false, fixedLine: true, extraColumn: false, totalsOrder: 3 })
  })
  it('M3: extra は臨時の列に足す', () => {
    expect(KIND_RULES.extra).toEqual({ label: '臨時', monthly: false, fixedLine: false, extraColumn: true, totalsOrder: 1 })
  })
  it('1 つの種類で monthly・fixedLine・extraColumn のうち立つのは多くて 1 つ', () => {
    for (const k of KIND_CODES) {
      const r = KIND_RULES[k]
      expect([r.monthly, r.fixedLine, r.extraColumn].filter(Boolean).length, k).toBeLessThanOrEqual(1)
    }
  })
  it('総計の並びは重ならない', () => {
    expect(new Set(KIND_CODES.map((k) => KIND_RULES[k].totalsOrder)).size).toBe(KIND_CODES.length)
  })
  it('category_kinds の code は表 M の code と同じ(種類は外部キーでこの一覧に限られる)', async () => {
    const { results } = await env.DB.prepare('SELECT code FROM category_kinds ORDER BY code').all<{ code: string }>()
    expect(results.map((r) => r.code)).toEqual([...KIND_CODES].sort())
  })
  it('知らない種類は黙って通さない', () => {
    expect(() => kindRule('nope')).toThrow('unknown category kind')
  })
  it('印の立つ種類の一覧', () => {
    expect(kindsWith('monthly')).toEqual(['variable'])
    expect(kindsWith('fixedLine')).toEqual(['fixed'])
    expect(kindsWith('extraColumn')).toEqual(['extra'])
  })
})
