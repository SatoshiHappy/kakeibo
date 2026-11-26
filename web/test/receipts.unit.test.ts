// レシートの読み取りの表示(表 R)と、保存した AI の読み取りを今の名前にする計算(worker/domain/receipts.ts)。API を通す確かめは receipts.test.ts
import { describe, expect, it } from 'vitest'
import { aiResultOf, readDisplay } from '../worker/domain/receipts'

describe('表 R: 読み取りの状態の表示', () => {
  const at = '2026-11-15T00:00:00Z'
  const plus = (s: number) => new Date(Date.parse(at) + s * 1000)
  it('R1 waiting・ちょうど 5 分 → 読み取り中', () => expect(readDisplay('waiting', at, plus(300))).toBe('reading'))
  it('R2 waiting・5 分 1 秒 → 時間切れ', () => expect(readDisplay('waiting', at, plus(301))).toBe('timed_out'))
  it('R3 read → 読めた', () => expect(readDisplay('read', at, plus(9999))).toBe('read'))
  it('R4 failed → 読めなかった', () => expect(readDisplay('failed', at, plus(0))).toBe('failed'))
})

describe('保存した AI の読み取りを今の名前にする', () => {
  it('商品の前の名前 categoryId を itemCategoryId にし、ほかの欄はそのまま', () => {
    const r = aiResultOf(JSON.stringify({ storeName: '店', items: [{ name: '牛乳', baseAmount: 200, categoryId: 5 }] }))
    expect(r).toEqual({ storeName: '店', items: [{ name: '牛乳', baseAmount: 200, itemCategoryId: 5 }] })
  })
  it('今の名前 itemCategoryId を持つ商品は変えない(categoryId があっても上書きしない)', () => {
    const r = aiResultOf(JSON.stringify({ items: [{ name: 'a', itemCategoryId: 3, categoryId: 9 }, { name: 'b', categoryId: 4 }] }))
    expect(r).toEqual({ items: [{ name: 'a', itemCategoryId: 3 }, { name: 'b', itemCategoryId: 4 }] })
  })
  it('商品の無い形はそのまま返す(契約の検査に任せる)', () => {
    expect(aiResultOf(JSON.stringify({ storeName: 'x' }))).toEqual({ storeName: 'x' })
    expect(aiResultOf(JSON.stringify({ items: 'broken' }))).toEqual({ items: 'broken' })
  })
})
