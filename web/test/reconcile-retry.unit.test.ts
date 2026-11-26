// 表 VR の VR22・VR23: 自動の紐づけが読んだ後の変化で断られたら、口の本体を 1 回だけやり直す(retryOnStaleAutoLink)
import { describe, expect, it } from 'vitest'
import { matchWindowDays, retryOnStaleAutoLink } from '../worker/services/reconcile'

const stale = () => new Error('D1_ERROR: NOT NULL constraint failed: statement_rows.source: SQLITE_CONSTRAINT')

describe('retryOnStaleAutoLink', () => {
  it('VR22 1 回目が断られたら本体を呼び直し、2 回目の結果を返す', async () => {
    let calls = 0
    const r = await retryOnStaleAutoLink(
      async () => {
        calls += 1
        if (calls === 1) throw stale()
        return 'ok'
      },
      () => 'changed',
    )
    expect([r, calls]).toEqual(['ok', 2])
  })
  it('VR23 2 回とも断られたら onStale(3 回目は呼ばない)', async () => {
    let calls = 0
    const r = await retryOnStaleAutoLink(
      async () => {
        calls += 1
        throw stale()
      },
      () => 'changed',
    )
    expect([r, calls]).toEqual(['changed', 2])
  })
  it('自動の紐づけの断りでない誤りはやり直さずに投げる', async () => {
    let calls = 0
    await expect(
      retryOnStaleAutoLink(
        async () => {
          calls += 1
          throw new Error('NOT NULL constraint failed: entries.updated_at')
        },
        () => 'changed',
      ),
    ).rejects.toThrow('entries.updated_at')
    expect(calls).toBe(1)
  })
})

describe('突き合わせの日の幅', () => {
  it('設定の文字を数にする(0 も可)', () => {
    expect(matchWindowDays({ MATCH_WINDOW_DAYS: '3' })).toBe(3)
    expect(matchWindowDays({ MATCH_WINDOW_DAYS: '0' })).toBe(0)
  })
  it('無い・数でない・負・小数は設定の誤りとして投げる(幅が無限になって何年も離れた組を候補にしない)', () => {
    for (const v of ['', 'x', '-1', '1.5', undefined as unknown as string]) expect(() => matchWindowDays({ MATCH_WINDOW_DAYS: v })).toThrow('MATCH_WINDOW_DAYS')
  })
})
