import { describe, expect, it } from 'vitest'
import { decodePaidFrom, defaultPaidFrom, encodePaidFrom, optionsWithCurrent, paidFromLabel } from './paidFrom'

const options = [
  { paymentMethod: 'rakuten_card', fromAssetId: null, label: '楽天カード' },
  { paymentMethod: 'wallet', fromAssetId: 5, label: 'さとの財布' },
]
const methods = [
  { code: 'rakuten_card', label: '楽天カード' },
  { code: 'cash', label: '現金' },
]
const wallets = [{ id: 5, name: 'さとの財布' }, { id: 6, name: 'みさの財布' }]

describe('支払元の選択肢(表 PF の脚注)', () => {
  it('組と <select> の値は行き来できる', () => {
    for (const p of [{ paymentMethod: 'wallet', fromAssetId: 5 }, { paymentMethod: 'rakuten_card', fromAssetId: null }]) expect(decodePaidFrom(encodePaidFrom(p))).toEqual(p)
  })
  it('名前: 財布は財布の名前、ほかは決済方法の名前(知らなければコード)', () => {
    expect(paidFromLabel({ paymentMethod: 'wallet', fromAssetId: 6 }, methods, wallets)).toBe('みさの財布')
    expect(paidFromLabel({ paymentMethod: 'cash', fromAssetId: null }, methods, wallets)).toBe('現金')
    expect(paidFromLabel({ paymentMethod: 'zzz', fromAssetId: null }, methods, wallets)).toBe('zzz')
  })
  it('今の組が選択肢に無ければ(過去の決済方法・ほかの選択肢に無い財布)先頭に足す。あれば・未選択なら足さない', () => {
    expect(optionsWithCurrent(options, { paymentMethod: 'cash', fromAssetId: null }, methods, wallets)[0]).toEqual({ paymentMethod: 'cash', fromAssetId: null, label: '現金' })
    expect(optionsWithCurrent(options, { paymentMethod: 'wallet', fromAssetId: 6 }, methods, wallets)).toHaveLength(3)
    expect(optionsWithCurrent(options, { paymentMethod: 'wallet', fromAssetId: 5 }, methods, wallets)).toBe(options)
    expect(optionsWithCurrent(options, { paymentMethod: '', fromAssetId: null }, methods, wallets)).toBe(options)
  })
  it('新しい入力の初めの値は選択肢の先頭。無ければ未選択', () => {
    expect(defaultPaidFrom(options)).toEqual({ paymentMethod: 'rakuten_card', fromAssetId: null })
    expect(defaultPaidFrom([])).toEqual({ paymentMethod: '', fromAssetId: null })
  })
})
