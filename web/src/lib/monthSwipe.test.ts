import { describe, expect, it } from 'vitest'
import { swipeAxis, swipeResult, swipeStep } from './monthSwipe'

describe('左右にはらって月を送る(見た目.md の表 MW)', () => {
  it('MW1・MW2 横の動きが縦より十分大きいときだけ横(月を送る)。小さい動きはまだ決めない', () => {
    expect(swipeAxis(4, 3)).toBeNull()
    expect(swipeAxis(40, 10)).toBe('x') // MW1
    expect(swipeAxis(-40, 10)).toBe('x')
    expect(swipeAxis(20, 18)).toBe('y') // MW2 斜め・縦はスクロール
    expect(swipeAxis(2, 40)).toBe('y')
  })
  it('左へはらうと次の月(+1)、右へは前の月(-1)', () => {
    expect(swipeStep(-50)).toBe(1)
    expect(swipeStep(50)).toBe(-1)
  })
  it('MW3・MW4 画面の 1/4 を超えるか、速くはらえば送る。どちらでもなければ戻る', () => {
    const base = { width: 400, canNext: true }
    expect(swipeResult({ ...base, dx: 120, ms: 600 })).toBe(-1) // MW3 遠く
    expect(swipeResult({ ...base, dx: -60, ms: 80 })).toBe(1) // MW3 速く
    expect(swipeResult({ ...base, dx: 60, ms: 600 })).toBeNull() // MW4
  })
  it('MW5 今月(進める最後の月)より先へは送らない。前の月へはいつでも送れる', () => {
    expect(swipeResult({ dx: -300, ms: 100, width: 400, canNext: false })).toBeNull()
    expect(swipeResult({ dx: 300, ms: 100, width: 400, canNext: false })).toBe(-1)
  })
})
