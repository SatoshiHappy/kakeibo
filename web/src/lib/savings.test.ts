import { describe, expect, it } from 'vitest'
import { savingsLine } from './savings'

describe('表 X ホームのへそくりの出し方', () => {
  it('X1: 足した月あり・見込みあり → 累計と、見込みを足した額', () => {
    expect(savingsLine({ total: 5000, months: 2, current: -1200 })).toEqual({ total: 5000, withCurrent: 3800 })
  })
  it('X2: 足した月あり・見込みなし → 累計だけ', () => {
    expect(savingsLine({ total: -300, months: 1, current: null })).toEqual({ total: -300, withCurrent: null })
  })
  it('X3: 足した月なし・見込みあり → 累計 0 と見込み', () => {
    expect(savingsLine({ total: 0, months: 0, current: 2000 })).toEqual({ total: 0, withCurrent: 2000 })
  })
  it('X4: 足した月なし・見込みなし・累計 0 → 出さない', () => {
    expect(savingsLine({ total: 0, months: 0, current: null })).toBeNull()
  })
  it('X6: 足した月なし・見込みなし・累計が 0 でない(へそくりから使った)→ 累計だけ', () => {
    expect(savingsLine({ total: -4000, months: 0, current: null })).toEqual({ total: -4000, withCurrent: null })
  })
  it('X5: 応答にへそくりが無い(今月でない月)→ 出さない', () => {
    expect(savingsLine(null)).toBeNull()
  })
})
