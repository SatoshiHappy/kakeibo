import { describe, expect, it } from 'vitest'
import { byDay, dayLabel, listHead, matches, rowMark, type ListExpense, type ListResponse } from './expenseList'

const methods = [
  { code: 'rakuten_card', label: '楽天カード', statementExpected: true },
  { code: 'unknown', label: '不明', statementExpected: false },
  { code: 'cash', label: '現金', statementExpected: false },
]
const e = (over: Partial<ListExpense>): ListExpense => ({
  id: 1,
  origin: 'person',
  receiptId: null,
  occurredOn: '2026-11-15',
  storeName: 's',
  paymentMethod: 'cash',
  fromAssetId: null,
  registeredBy: 'アリス',
  amount: 100,
  statementRowCount: 0,
  diff: null,
  noStatementAcked: false,
  acceptedDiff: null,
  recurring: false,
  itemCategoryIds: [1],
  ...over,
})

describe('表 W 一覧の行の印', () => {
  it('W1: 人の支出で明細が無く、明細に載るはずの支払いなら明細待ち', () => {
    expect(rowMark(e({ paymentMethod: 'rakuten_card' }), methods)).toEqual({ row: 'W1', label: '明細待ち' })
  })
  it('W2: 人の支出で明細が無く、明細に載らない支払いなら印なし', () => {
    expect(rowMark(e({ paymentMethod: 'cash' }), methods)).toEqual({ row: 'W2', label: null })
    expect(rowMark(e({ paymentMethod: 'unknown' }), methods).row).toBe('W2')
  })
  it('W3: 明細と紐づけられ差が 0 なら明細と一致(支払いによらない)', () => {
    expect(rowMark(e({ statementRowCount: 1, diff: 0, paymentMethod: 'rakuten_card' }), methods)).toEqual({ row: 'W3', label: '明細と一致' })
    expect(rowMark(e({ statementRowCount: 2, diff: 0, paymentMethod: 'unknown' }), methods).row).toBe('W3')
  })
  it('W4: 明細と紐づけられ差があれば差あり(支払いによらない)', () => {
    expect(rowMark(e({ statementRowCount: 1, diff: -20, paymentMethod: 'rakuten_card' }), methods)).toEqual({ row: 'W4', label: '差あり' })
    expect(rowMark(e({ statementRowCount: 1, diff: 5, paymentMethod: 'unknown' }), methods).row).toBe('W4')
  })
  it('W5: 明細データから作った支出(未登録の支出と手数料の支出)は「未登録」', () => {
    expect(rowMark(e({ origin: 'statement_purchase', statementRowCount: 1, diff: 0, paymentMethod: 'rakuten_card' }), methods)).toEqual({ row: 'W5', label: '未登録' })
    expect(rowMark(e({ origin: 'statement_fee', statementRowCount: 1, diff: 0 }), methods).row).toBe('W5')
  })
  it('W6: 明細に載るはずで紐づけられていないが、「明細に無い」を確認済みなら確認済み(明細待ちに数えない)', () => {
    const acked = e({ paymentMethod: 'rakuten_card', noStatementAcked: true })
    expect(rowMark(acked, methods)).toEqual({ row: 'W6', label: '確認済み(明細なし)' })
    // 明細に載らない支払いは確認の有無によらず印なし(W2)
    expect(rowMark(e({ paymentMethod: 'cash', noStatementAcked: true }), methods).row).toBe('W2')
  })
  it('W7: 差を「このまま」にした額と今の差が同じなら差を確認済み。差が変わると W4 に戻る', () => {
    expect(rowMark(e({ statementRowCount: 1, diff: -20, acceptedDiff: -20, paymentMethod: 'rakuten_card' }), methods)).toEqual({ row: 'W7', label: '差を確認済み' })
    expect(rowMark(e({ statementRowCount: 1, diff: -30, acceptedDiff: -20, paymentMethod: 'rakuten_card' }), methods).row).toBe('W4')
  })
})

describe('絞り込み', () => {
  const data: ListResponse = {
    wallets: [],
    amounts: [],
    expenses: [],
    itemCategories: [
      { id: 1, name: '食費', kind: 'variable', retired: false, systemRole: null },
      { id: 4, name: '家賃', kind: 'fixed', retired: false, systemRole: null },
      { id: 19, name: '未分類', kind: 'variable', retired: false, systemRole: 'uncategorized' },
    ],
    paymentMethods: methods,
  }
  it('固定費・未分類は商品の商品カテゴリのどれかが当たれば。明細待ちは W1 だけ(W6 は数えない)', () => {
    expect(matches('fixed', e({ itemCategoryIds: [1, 4] }), data)).toBe(true)
    expect(matches('fixed', e({ itemCategoryIds: [1] }), data)).toBe(false)
    expect(matches('uncategorized', e({ itemCategoryIds: [19] }), data)).toBe(true)
    expect(matches('waiting', e({ paymentMethod: 'rakuten_card' }), data)).toBe(true)
    expect(matches('waiting', e({ paymentMethod: 'cash' }), data)).toBe(false)
    expect(matches('waiting', e({ paymentMethod: 'rakuten_card', noStatementAcked: true }), data)).toBe(false)
    expect(matches('all', e({}), data)).toBe(true)
  })
})

describe('日ごとのまとめ', () => {
  it('同じ日をまとめて合計を出す。曜日は日付から', () => {
    const days = byDay([e({ id: 1, occurredOn: '2026-11-15', amount: 100 }), e({ id: 2, occurredOn: '2026-11-15', amount: 50 }), e({ id: 3, occurredOn: '2026-11-14', amount: 7 })])
    expect(days.map((d) => [d.date, d.total, d.expenses.length])).toEqual([
      ['2026-11-15', 150, 2],
      ['2026-11-14', 7, 1],
    ])
    expect(dayLabel('2026-11-15')).toBe('11月15日(日)')
  })
})

describe('一覧の右上(変動費と特別費)', () => {
  const a = (id: number, kind: string, amount: number, budget: number | null = null) => ({ itemCategoryId: id, name: `c${id}`, kind, amount, budget })
  it('変動費はホームの合計と同じ(予算のある・無い変動費の和)。特別費は特別費の種類の和。固定費・へそくりからは数えない', () => {
    expect(listHead([a(1, 'variable', 1200, 5000), a(2, 'variable', 300), a(3, 'fixed', 85000), a(4, 'extra', 32000), a(5, 'savings', 900)])).toEqual({ variable: 1500, extra: 32000 })
  })
  it('支出の無い月はどちらも 0(特別費 ¥0 も出す)', () => {
    expect(listHead([])).toEqual({ variable: 0, extra: 0 })
  })
})
