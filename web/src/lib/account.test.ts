import { describe, expect, it } from 'vitest'
import { accountAlerts, accountRows, type Account } from './account'

const a = (over: Partial<Account> = {}): Account => ({
  balance: { recordedOn: '2026-11-26', amount: 500000 },
  bankNow: 500000,
  cardUnbilled: 30000,
  receivable: 0,
  available: 470000,
  wedding: 75000,
  reserved: 25000,
  thisMonth: 40000,
  hesokuri: 330000,
  weddingShortage: 0,
  ...over,
})

describe('表 AB 口座の内訳の出し方', () => {
  it('AB2: 元の行(口座・引き落とし待ち)と、除く分の行(結婚資金・取り置き・今月の分)。振込の待ちが 0 なら出さない', () => {
    const r = accountRows(a())
    expect(r.sources).toEqual([
      { label: '家計の口座', amount: 500000 },
      { label: 'カードの引き落とし待ち', amount: -30000 },
    ])
    expect(r.available).toBe(470000)
    expect(r.reserves.map((x) => [x.label, x.amount])).toEqual([
      ['結婚資金', -75000],
      ['取り置き', -25000],
      ['今月の分', -40000],
    ])
  })
  it('振込の待ちが正でも負でも出す', () => {
    expect(accountRows(a({ receivable: 1 })).sources.at(-1)).toEqual({ label: 'これから入る振込', amount: 1 })
    expect(accountRows(a({ receivable: -1 })).sources.at(-1)).toEqual({ label: 'これから入る振込', amount: -1 })
  })
  it('AB2・AB3: へそくりは 0 なら赤くせず、−1 なら赤', () => {
    expect(accountAlerts(a({ hesokuri: 0 })).hesokuriBad).toBe(false)
    expect(accountAlerts(a({ hesokuri: 1 })).hesokuriBad).toBe(false)
    expect(accountAlerts(a({ hesokuri: -1 })).hesokuriBad).toBe(true)
  })
  it('AB4: 結婚資金に足りなければその額、足りていれば出さない', () => {
    expect(accountAlerts(a({ weddingShortage: 0 })).shortage).toBeNull()
    expect(accountAlerts(a({ weddingShortage: 1 })).shortage).toBe(1)
  })
})
