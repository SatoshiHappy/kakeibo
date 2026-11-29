// 突き合わせの日の幅(設定の MATCH_WINDOW_DAYS を数にする)
import { describe, expect, it } from 'vitest'
import { matchWindowDays } from '../worker/services/reconcile'

describe('突き合わせの日の幅', () => {
  it('設定の文字を数にする(0 も可)', () => {
    expect(matchWindowDays({ MATCH_WINDOW_DAYS: '3' })).toBe(3)
    expect(matchWindowDays({ MATCH_WINDOW_DAYS: '0' })).toBe(0)
  })
  it('無い・数でない・負・小数は設定の誤りとして投げる(幅が無限になって何年も離れた組を候補にしない)', () => {
    for (const v of ['', 'x', '-1', '1.5', undefined as unknown as string]) expect(() => matchWindowDays({ MATCH_WINDOW_DAYS: v })).toThrow('MATCH_WINDOW_DAYS')
  })
})
