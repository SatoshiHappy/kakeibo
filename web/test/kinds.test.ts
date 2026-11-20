// 表 M 費目の種類ごとの扱い(shared/kinds.ts)
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { KIND_CODES, KIND_RULES, kindRule, kindsWith } from '../shared/kinds'

describe('表 M 費目の種類ごとの扱い', () => {
  it('M1: variable は毎月変わる支出に数える', () => {
    expect(KIND_RULES.variable).toEqual({ label: '毎月変わる', monthly: true, fixedLine: false, extraColumn: false, withdraw: false, totalsOrder: 2, help: 'ホームの合計と円グラフに出し、予算と比べます。' })
  })
  it('M2: fixed は固定費の 1 行に入れる', () => {
    expect(KIND_RULES.fixed).toEqual({ label: '固定費', monthly: false, fixedLine: true, extraColumn: false, withdraw: false, totalsOrder: 3, help: 'ホームの合計の下の 1 行に出します。' })
  })
  it('M3: extra は臨時の列に足す', () => {
    expect(KIND_RULES.extra).toEqual({ label: '臨時', monthly: false, fixedLine: false, extraColumn: true, withdraw: false, totalsOrder: 1, help: '推移の表の臨時の列と、費目ごとの合計の画面に出します。' })
  })
  it('M4: savings は浮いた額の累計から引く(毎月変わる支出・固定費の 1 行・臨時の列のどれにも入れない)', () => {
    expect(KIND_RULES.savings).toEqual({ label: '貯蓄から', monthly: false, fixedLine: false, extraColumn: false, withdraw: true, totalsOrder: 4, help: '浮いた額の累計から引きます。' })
  })
  it('1 つの種類で monthly・fixedLine・extraColumn・withdraw のうち立つのは多くて 1 つ', () => {
    for (const k of KIND_CODES) {
      const r = KIND_RULES[k]
      expect([r.monthly, r.fixedLine, r.extraColumn, r.withdraw].filter(Boolean).length, k).toBeLessThanOrEqual(1)
    }
  })
  it('総計の並びは重ならない', () => {
    expect(new Set(KIND_CODES.map((k) => KIND_RULES[k].totalsOrder)).size).toBe(KIND_CODES.length)
  })
  it('category_kinds の code は表 M の code と同じ(種類は外部キーでこの一覧に限られる)', async () => {
    const { results } = await env.DB.prepare('SELECT code FROM category_kinds ORDER BY code').all<{ code: string }>()
    expect(results.map((r) => r.code)).toEqual([...KIND_CODES].sort())
  })
  it('M0: 表 M に無い code(古い画面に新しい種類が来たとき)は印を立てず、名前は code のまま。Object の名前も同じ', () => {
    for (const code of ['nope', 'constructor', 'toString', '__proto__']) {
      expect(kindRule(code), code).toEqual({ label: code, monthly: false, fixedLine: false, extraColumn: false, withdraw: false, totalsOrder: Number.MAX_SAFE_INTEGER, help: '' })
    }
  })
  it('印の立つ種類の一覧', () => {
    expect(kindsWith('monthly')).toEqual(['variable'])
    expect(kindsWith('fixedLine')).toEqual(['fixed'])
    expect(kindsWith('extraColumn')).toEqual(['extra'])
    expect(kindsWith('withdraw')).toEqual(['savings'])
  })
})

describe('移行 0003: 貯蓄から', () => {
  it('初めからの費目「貯蓄から」は種類 savings で、ほかの費目の後ろに並ぶ', async () => {
    const row = await env.DB.prepare("SELECT kind, sort_order AS sortOrder, retired_at AS retiredAt FROM categories WHERE name = '貯蓄から'").first<{ kind: string; sortOrder: number; retiredAt: string | null }>()
    expect(row).toMatchObject({ kind: 'savings', retiredAt: null })
    const max = await env.DB.prepare("SELECT MAX(sort_order) AS m FROM categories WHERE name <> '貯蓄から'").first<{ m: number }>()
    expect(row!.sortOrder).toBeGreaterThan(max!.m)
  })
})
