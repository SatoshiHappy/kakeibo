// 日付の計算だけの関数(shared/dates.ts)の単体テスト。D1 を使わず Node でも走る(名前が *.unit.test.ts = ミューテーションテストの対象)
import { describe, expect, it } from 'vitest'
import { addDays, addMonths, daysBetween, isRealDate, jstDate, nowIso, weekdayOf } from '../shared/dates'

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

describe('今の時刻と日本時間の日付', () => {
  it('今の時刻は秒までの UTC の ISO 8601(ミリ秒を落とす)', () => {
    expect(nowIso(new Date('2026-11-30T14:59:59.999Z'))).toBe('2026-11-30T14:59:59Z')
    expect(nowIso(new Date('2026-11-30T15:00:00.000Z'))).toBe('2026-11-30T15:00:00Z')
  })
  it('日本時間の日付は UTC の 15 時で翌日になる(境: 14:59:59・15:00:00。年の境も)', () => {
    expect(jstDate(new Date('2026-11-30T14:59:59Z'))).toBe('2026-11-30')
    expect(jstDate(new Date('2026-11-30T15:00:00Z'))).toBe('2026-12-01')
    expect(jstDate(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01')
  })
})

describe('月と日を足す', () => {
  it('月を足す・引く(年をまたぐ・12 か月)', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-11', 0)).toBe('2026-11')
    expect(addMonths('2026-11', -12)).toBe('2025-11')
    expect(addMonths('2026-11', 14)).toBe('2028-01')
  })
  it('日を足す・引く(月末・うるう年の 2 月・年の境)', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
    expect(addDays('2026-11-26', 0)).toBe('2026-11-26')
  })
})

describe('日数', () => {
  it('from から to までの日数(向きで符号が変わる・月と年とうるう年をまたぐ)', () => {
    expect(daysBetween('2026-11-26', '2026-11-26')).toBe(0)
    expect(daysBetween('2026-11-26', '2026-11-27')).toBe(1)
    expect(daysBetween('2026-11-27', '2026-11-26')).toBe(-1)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2)
  })
})

describe('weekdayOf', () => {
  it('日の曜日(0 = 日曜 … 6 = 土曜)', () => {
    expect(weekdayOf('2026-12-27')).toBe(0)
    expect(weekdayOf('2026-11-27')).toBe(5)
    expect(weekdayOf('2027-02-27')).toBe(6)
  })
})
