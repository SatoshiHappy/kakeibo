// 口が作る要求の鍵の前置き(shared/server-keys.ts)の計算だけのテスト(D1 を使わない。ミューテーションテストの対象)
import { describe, expect, it } from 'vitest'
import { isServerKey, SERVER_KEY } from '../shared/server-keys'

describe('口の鍵の前置き', () => {
  it('前置きのどれかで始まる鍵だけが口の鍵(途中に含むだけ・前置きの手前で切れたものは違う)', () => {
    for (const p of Object.values(SERVER_KEY)) expect(isServerKey(`${p}1`)).toBe(true)
    expect(isServerKey('recurring-1-2026-12-27')).toBe(true)
    expect(isServerKey('my-recurring-1')).toBe(false)
    expect(isServerKey('recurring')).toBe(false)
    expect(isServerKey('tray-abc')).toBe(false)
    expect(isServerKey('')).toBe(false)
  })
})
