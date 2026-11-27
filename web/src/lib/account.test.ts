import { describe, expect, it } from 'vitest'
import { accountAlerts, accountRows, type Account } from './account'

const a = (over: Partial<Account> = {}): Account => ({
  balance: { recordedOn: '2026-11-28', amount: 500000 },
  emergency: 0,
  wedding: 75000,
  fixed: 80000,
  cardUnbilled: 30000,
  receivable: 0,
  reserved: 25000,
  budgetRest: 10000,
  hesokuri: 280000,
  weddingShortage: 0,
  ...over,
})

describe('表 AB 口座の内訳の出し方', () => {
  it('AB2: 上から 口座残高・結婚資金・固定費・今月の支出・取り置き・残り予算(引く行は負)。もしもの時のお金・振込予定が 0 なら出さない', () => {
    expect(accountRows(a()).map((x) => [x.label, x.amount])).toEqual([
      ['口座残高', 500000],
      ['結婚資金', -75000],
      ['固定費', -80000],
      ['今月の支出', -30000],
      ['取り置き', -25000],
      ['残り予算', -10000],
    ])
  })
  it('AB2: 計算式(i ボタン)は計算する行だけ。入れた額そのままの口座残高・もしもの時のお金には無い', () => {
    const rows = accountRows(a({ emergency: 1, receivable: 1 }))
    expect(rows.filter((r) => r.formula === null).map((r) => r.label)).toEqual(['口座残高', 'もしもの時のお金'])
    for (const r of rows) if (r.formula !== null) expect(r.formula.startsWith(`${r.label} = `)).toBe(true)
  })
  it('AB2: もしもの時のお金は 0 でなければ口座残高の次に出す', () => {
    expect(accountRows(a({ emergency: 200000 }))[1]).toMatchObject({ label: 'もしもの時のお金', amount: -200000 })
  })
  it('振込予定は正でも負でも今月の支出の次に出す', () => {
    expect(accountRows(a({ receivable: 1 }))[4]).toMatchObject({ label: '振込予定', amount: 1 })
    expect(accountRows(a({ receivable: -1 }))[4]).toMatchObject({ label: '振込予定', amount: -1 })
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
