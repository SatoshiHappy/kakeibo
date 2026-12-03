// ホームの今月の面(見た目.md 表 TH)
import { describe, expect, it } from 'vitest'
import { daysLeftInMonth, heroView } from './hero'

const base = { budget: 126000, isCurrent: true, monthName: '11月', today: '2026-12-03' }

describe('表 TH', () => {
  it('TH1 予算なし・今月 → 「今月使ったのは」と使った額(1 日あたり・ゲージなし)', () => {
    expect(heroView({ ...base, budget: 0, used: 5000 })).toEqual({ title: '今月使ったのは', lead: '', amount: 5000, over: false, perDay: null, meter: null })
  })
  it('TH2 予算なし・過ぎた月 → 「11月に使ったのは」', () => {
    expect(heroView({ ...base, budget: 0, used: 5000, isCurrent: false }).title).toBe('11月に使ったのは')
  })
  it('TH3 予算あり・残り > 0(1 円)・今月 → 「あと」と 1 日あたり(今日を含む月末までの日数で割って切り捨て)', () => {
    expect(heroView({ ...base, used: 48320 })).toMatchObject({ title: '今月使えるのは', lead: 'あと', amount: 77680, perDay: 2678, meter: 38 })
    expect(heroView({ ...base, used: 125999 })).toMatchObject({ lead: 'あと', amount: 1, perDay: 0 })
  })
  it('TH4 予算あり・残り = 0・今月 → 「あと ¥0」で 1 日あたりなし', () => {
    expect(heroView({ ...base, used: 126000 })).toMatchObject({ lead: 'あと', amount: 0, over: false, perDay: null, meter: 100 })
  })
  it('TH5 予算あり・残り < 0(−1 円)・今月 → 「超過」を赤で(1 日あたりなし・ゲージは 100)', () => {
    expect(heroView({ ...base, used: 126001 })).toMatchObject({ title: '今月使えるのは', lead: '超過', amount: 1, over: true, perDay: null, meter: 100 })
  })
  it('TH6 予算あり・残り >= 0・過ぎた月 → 「11月に残ったのは」で 1 日あたりなし', () => {
    expect(heroView({ ...base, used: 100000, isCurrent: false })).toMatchObject({ title: '11月に残ったのは', lead: 'あと', amount: 26000, perDay: null })
  })
  it('TH7 予算あり・残り < 0・過ぎた月 → 「11月に残ったのは」「超過」', () => {
    expect(heroView({ ...base, used: 130000, isCurrent: false })).toMatchObject({ title: '11月に残ったのは', lead: '超過', amount: 4000, over: true })
  })
  it('今日を含む月末までの日数(月末は 1・月初は月の日数・うるう年の 2 月)', () => {
    expect(daysLeftInMonth('2026-12-03')).toBe(29)
    expect(daysLeftInMonth('2026-12-31')).toBe(1)
    expect(daysLeftInMonth('2026-12-01')).toBe(31)
    expect(daysLeftInMonth('2028-02-01')).toBe(29)
  })
})
