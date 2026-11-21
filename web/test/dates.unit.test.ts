// 日付の計算だけの関数(shared/dates.ts)の単体テスト。D1 を使わず Node でも走る(名前が *.unit.test.ts = ミューテーションテストの対象)
import { describe, expect, it } from 'vitest'
import { isRealDate } from '../shared/dates'

describe('本当にある日か', () => {
  it('ある日は通す(月の終わり・閏年の 2 月 29 日を含む)', () => {
    for (const v of ['2026-01-01', '2026-01-31', '2026-02-28', '2028-02-29', '2026-12-31']) expect(isRealDate(v)).toBe(true)
  })
  it('無い日は断る(月の終わりの次の日・平年の 2 月 29 日・月 0 と 13・日 0 と 32)', () => {
    for (const v of ['2026-02-29', '2026-04-31', '2026-02-30', '2026-00-10', '2026-13-01', '2026-01-00', '2026-01-32']) expect(isRealDate(v)).toBe(false)
  })
  it('YYYY-MM-DD の形でなければ断る(桁の欠け・前後の文字・時刻つき・空)', () => {
    for (const v of ['2026-1-01', '2026-01-1', ' 2026-01-01', '2026-01-01 ', '2026-01-01T00:00:00Z', '', '20260101']) expect(isRealDate(v)).toBe(false)
  })
  it('年を広げた形(+010000-01)は Date が読めて日付に戻せても断る(形の確かめが要る場面)', () => {
    expect(isRealDate('+010000-01')).toBe(false)
  })
})
