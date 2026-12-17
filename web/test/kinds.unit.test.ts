// 表 M 商品カテゴリの種類ごとの扱い(shared/kinds.ts)の計算だけのテスト。D1 を使わず Node でも走る(名前が *.unit.test.ts = ミューテーションテストの対象。基盤 §8.3 の段 0)。
// category_kinds との一致と移行のテストは kinds.test.ts。題の種類の名前は今の画面の言葉(用語集の言葉に揃えるのは基盤 §8.3 の段 8)
import { describe, expect, it } from 'vitest'
import { KIND_CODES, KIND_RULES, kindRule, kindsWith } from '../shared/kinds'

describe('表 M 商品カテゴリの種類ごとの扱い', () => {
  it('M1: variable は変動費に数える', () => {
    expect(KIND_RULES.variable).toEqual({ label: '変動費', monthly: true, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: true, totalsOrder: 2 })
  })
  it('M2: fixed は固定費の 1 行に入れる', () => {
    expect(KIND_RULES.fixed).toEqual({ label: '固定費', monthly: false, fixedLine: true, extraColumn: false, withdraw: false, topUp: false, selectable: true, totalsOrder: 3 })
  })
  it('M3: extra は特別費の列に足し、振込に上乗せする。商品カテゴリの種類には選べない(負担で選ぶ = 表 BD)', () => {
    expect(KIND_RULES.extra).toEqual({ label: '特別費', monthly: false, fixedLine: false, extraColumn: true, withdraw: false, topUp: true, selectable: false, totalsOrder: 1 })
  })
  it('M4: savings はへそくりの累計から引く(変動費・固定費の 1 行・特別費の列のどれにも入れない)', () => {
    expect(KIND_RULES.savings).toEqual({ label: 'へそくりから', monthly: false, fixedLine: false, extraColumn: false, withdraw: true, topUp: false, selectable: false, totalsOrder: 4 })
  })
  it('M5: wedding は選べず、扱いの印も立てない(結婚資金から払うことは無い)', () => {
    expect(KIND_RULES.wedding).toEqual({ label: '結婚資金から', monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: false, totalsOrder: 5 })
  })
  it('M6: personal(自費)は振込に上乗せするだけで、商品カテゴリの種類には選べない', () => {
    expect(KIND_RULES.personal).toEqual({ label: '自費', monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: true, selectable: false, totalsOrder: 6 })
  })
  it('1 つの種類で行き先の印(monthly・fixedLine・extraColumn・withdraw)のうち立つのは多くて 1 つ', () => {
    for (const k of KIND_CODES) {
      const r = KIND_RULES[k]
      expect([r.monthly, r.fixedLine, r.extraColumn, r.withdraw].filter(Boolean).length, k).toBeLessThanOrEqual(1)
    }
  })
  it('総計の並びは重ならない', () => {
    expect(new Set(KIND_CODES.map((k) => KIND_RULES[k].totalsOrder)).size).toBe(KIND_CODES.length)
  })
  it('M0: 表 M に無い code(古い画面に新しい種類が来たとき)は印を立てず(選べない)、名前は code のまま。Object の名前も同じ', () => {
    for (const code of ['nope', 'constructor', 'toString', '__proto__']) {
      expect(kindRule(code), code).toEqual({ label: code, monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: false, totalsOrder: Number.MAX_SAFE_INTEGER })
    }
  })
  it('印の立つ種類の一覧', () => {
    expect(kindsWith('monthly')).toEqual(['variable'])
    expect(kindsWith('fixedLine')).toEqual(['fixed'])
    expect(kindsWith('extraColumn')).toEqual(['extra'])
    expect(kindsWith('withdraw')).toEqual(['savings'])
    expect(kindsWith('topUp')).toEqual(['extra', 'personal'])
    expect(kindsWith('selectable')).toEqual(['variable', 'fixed'])
  })
})
