import { describe, expect, it } from 'vitest'
import { monthChoices, pickMonth } from './totalsRange'

describe('合計の画面の期間', () => {
  it('選べる月は記録のいちばん古い月から今月まで(新しい順・年をまたぐ)。記録が無ければ今月だけ', () => {
    expect(monthChoices('2025-11', '2026-02')).toEqual(['2026-02', '2026-01', '2025-12', '2025-11'])
    expect(monthChoices('2026-02', '2026-02')).toEqual(['2026-02'])
    expect(monthChoices(null, '2026-02')).toEqual(['2026-02'])
    // 先の日付の記録は無い(口が断る)が、来ても今月から始める
    expect(monthChoices('2026-03', '2026-02')).toEqual(['2026-02'])
  })
  it('始めを終わりより後にすると終わりも揃える。終わりを始めより前にすると始めも揃える。同じ月はそのまま', () => {
    const r = { from: '2026-04', to: '2026-09' }
    expect(pickMonth(r, 'from', '2026-06')).toEqual({ from: '2026-06', to: '2026-09' })
    expect(pickMonth(r, 'from', '2026-09')).toEqual({ from: '2026-09', to: '2026-09' })
    expect(pickMonth(r, 'from', '2026-10')).toEqual({ from: '2026-10', to: '2026-10' })
    expect(pickMonth(r, 'to', '2026-04')).toEqual({ from: '2026-04', to: '2026-04' })
    expect(pickMonth(r, 'to', '2026-03')).toEqual({ from: '2026-03', to: '2026-03' })
    expect(pickMonth(r, 'to', '2026-11')).toEqual({ from: '2026-04', to: '2026-11' })
  })
})
