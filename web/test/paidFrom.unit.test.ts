// 表 PF(支払元の判定)と選択肢の並び。正本: docs/設計/データと照合.md 表 PF
import { describe, expect, it } from 'vitest'
import { judgePaidFrom, paidFromOptions } from '../worker/domain/paidFrom'

const card = { code: 'rakuten_card', card_compatible: 1, selectable: 1 }
const other = { code: 'household_other', card_compatible: 0, selectable: 1 }
const wallet = { code: 'wallet', card_compatible: 0, selectable: 1 }
const cash = { code: 'cash', card_compatible: 0, selectable: 0 }
const myWallet = { id: 5, kind: 'wallet', owner_id: 1, retired_at: null }

describe('表 PF 支出の支払元', () => {
  it('PF1: 選べる・財布でない決済方法で出る資産が空なら書ける(カードと合うかを返す)', () => {
    expect(judgePaidFrom({ paymentMethod: 'rakuten_card', fromAssetId: null }, card, null, null)).toEqual({ cardCompatible: true })
    expect(judgePaidFrom({ paymentMethod: 'household_other', fromAssetId: null }, other, null, null)).toEqual({ cardCompatible: false })
  })
  it('PF2: 選べる・財布でない決済方法に出る資産を付けたら断る', () => {
    expect(judgePaidFrom({ paymentMethod: 'rakuten_card', fromAssetId: 5 }, card, myWallet, null)).toBeNull()
  })
  it('PF3: 財布はやめていない人の財布なら書ける', () => {
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: 5 }, wallet, myWallet, null)).toEqual({ cardCompatible: false })
  })
  it('PF4: 財布で、出る資産が空・無い・人の財布でない・やめた財布なら断る', () => {
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: null }, wallet, null, null)).toBeNull()
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: 9 }, wallet, null, null)).toBeNull()
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: 6 }, wallet, { id: 6, kind: 'savings', owner_id: 1, retired_at: null }, null)).toBeNull()
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: 7 }, wallet, { id: 7, kind: 'wallet', owner_id: null, retired_at: null }, null)).toBeNull()
    expect(judgePaidFrom({ paymentMethod: 'wallet', fromAssetId: 5 }, wallet, { ...myWallet, retired_at: '2026-11-01T00:00:00Z' }, null)).toBeNull()
  })
  it('PF5: 選べない値・やめた財布は、直す支出の今の組と同じときだけ書ける(今の組を先に見る)', () => {
    const cashPair = { paymentMethod: 'cash', fromAssetId: null }
    expect(judgePaidFrom(cashPair, cash, null, null)).toBeNull() // 作る
    expect(judgePaidFrom(cashPair, cash, null, cashPair)).toEqual({ cardCompatible: false })
    expect(judgePaidFrom(cashPair, cash, null, { paymentMethod: 'rakuten_card', fromAssetId: null })).toBeNull()
    const retired = { ...myWallet, retired_at: '2026-11-01T00:00:00Z' }
    const walletPair = { paymentMethod: 'wallet', fromAssetId: 5 }
    expect(judgePaidFrom(walletPair, wallet, retired, walletPair)).toEqual({ cardCompatible: false })
    expect(judgePaidFrom(walletPair, wallet, retired, { paymentMethod: 'wallet', fromAssetId: 8 })).toBeNull()
  })
  it('PF6: 無いコードは断る(今の組と同じでも)', () => {
    expect(judgePaidFrom({ paymentMethod: 'bitcoin', fromAssetId: null }, null, null, null)).toBeNull()
    expect(judgePaidFrom({ paymentMethod: 'bitcoin', fromAssetId: null }, null, null, { paymentMethod: 'bitcoin', fromAssetId: null })).toBeNull()
  })
})

describe('支払元の選択肢(表 PF の脚注)', () => {
  const methods = [
    { code: 'rakuten_card', label: '楽天カード' },
    { code: 'wallet', label: '財布' },
    { code: 'household_other', label: 'その他の家計' },
  ]
  const wallets = [
    { id: 11, name: 'さとの財布', owner_id: 1, retired_at: null },
    { id: 13, name: 'ほかの財布', owner_id: 3, retired_at: null },
    { id: 12, name: 'みさの財布', owner_id: 2, retired_at: null },
    { id: 14, name: 'やめた財布', owner_id: 4, retired_at: '2026-11-01T00:00:00Z' },
  ]
  it('決済方法の並びのまま、財布はやめていない財布ごとに開き、ログインした人の財布を先にほかは名義の順', () => {
    expect(paidFromOptions(methods, wallets, 2).map((o) => [o.paymentMethod, o.fromAssetId, o.label])).toEqual([
      ['rakuten_card', null, '楽天カード'],
      ['wallet', 12, 'みさの財布'],
      ['wallet', 11, 'さとの財布'],
      ['wallet', 13, 'ほかの財布'],
      ['household_other', null, 'その他の家計'],
    ])
  })
})
