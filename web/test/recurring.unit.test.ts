// 毎月決まった支出の日付の規則(worker/domain/recurring.ts)。D1 を使わない(ミューテーションテストの対象)。表 Q の行は recurring.test.ts
import { describe, expect, it } from 'vitest'
import { dateIn, firstOn, nextAfter } from '../worker/domain/recurring'

describe('日付の計算', () => {
  it('その月に無い日は月末(2 月 31 日 → 28 日、うるう年 → 29 日)', () => {
    expect(dateIn('2026-02', 31)).toBe('2026-02-28')
    expect(dateIn('2028-02', 31)).toBe('2028-02-29')
    expect(dateIn('2026-04', 31)).toBe('2026-04-30')
    expect(dateIn('2026-11', 27)).toBe('2026-11-27')
  })
  it('次の月は登録の日で決める(月末に寄せた後も 31 日に戻る)・年をまたぐ', () => {
    expect(nextAfter('2026-02-28', 31)).toBe('2026-03-31')
    expect(nextAfter('2026-12-27', 27)).toBe('2027-01-27')
  })
  it('最初の日: 今日がその日なら今日、過ぎていれば次の月', () => {
    expect(firstOn('2026-11-16', 16)).toBe('2026-11-16')
    expect(firstOn('2026-11-16', 15)).toBe('2026-12-15')
    expect(firstOn('2026-11-16', 27)).toBe('2026-11-27')
  })
})
