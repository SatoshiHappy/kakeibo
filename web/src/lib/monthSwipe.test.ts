import { describe, expect, it } from 'vitest'
import { recentSpeed, swipeAxis, swipeResult, swipeStep } from './monthSwipe'

describe('左右にはらって月を送る(見た目.md の表 MW)', () => {
  it('MW1・MW2 横の動きが縦より十分大きいときだけ横(月を送る)。小さい動きはまだ決めない', () => {
    expect(swipeAxis(4, 3)).toBeNull()
    expect(swipeAxis(40, 10)).toBe('x') // MW1
    expect(swipeAxis(-40, 10)).toBe('x')
    expect(swipeAxis(20, 16)).toBe('x') // 少し斜め(親指の弧)は横
    expect(swipeAxis(20, 18)).toBe('y') // MW2 斜め・縦はスクロール
    expect(swipeAxis(2, 40)).toBe('y')
  })
  it('左へはらうと次の月(+1)、右へは前の月(-1)', () => {
    expect(swipeStep(-50)).toBe(1)
    expect(swipeStep(50)).toBe(-1)
  })
  it('MW3・MW4 画面の 1/5 を超えるか、離す直前に速くはらえば送る。どちらでもなければ戻る', () => {
    const base = { width: 400, canNext: true }
    expect(swipeResult({ ...base, dx: 90, vx: 0.1 })).toBe(-1) // MW3 遠く(1/5 = 80 を超える)
    expect(swipeResult({ ...base, dx: -40, vx: -0.5 })).toBe(1) // MW3 速く
    expect(swipeResult({ ...base, dx: 60, vx: 0.1 })).toBeNull() // MW4
    expect(swipeResult({ ...base, dx: 60, vx: -0.6 })).toBeNull() // MW4 行きすぎて戻した指は送らない
  })
  it('MW5 今月(進める最後の月)より先へは送らない。前の月へはいつでも送れる', () => {
    expect(swipeResult({ dx: -300, vx: -1, width: 400, canNext: false })).toBeNull()
    expect(swipeResult({ dx: 300, vx: 1, width: 400, canNext: false })).toBe(-1)
  })
  it('離す直前の速さは最後の 0.1 秒の点で測る(ためらってからはらっても速いとみなす)', () => {
    expect(recentSpeed([{ x: 0, t: 0 }, { x: 5, t: 400 }, { x: 25, t: 450 }, { x: 45, t: 500 }])).toBeCloseTo(0.4)
    expect(recentSpeed([{ x: 0, t: 0 }])).toBe(0)
    expect(recentSpeed([])).toBe(0)
  })
})
