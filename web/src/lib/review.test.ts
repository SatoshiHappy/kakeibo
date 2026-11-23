import { describe, expect, it } from 'vitest'
import { cardOf, type StatementRow, type Expense, confirmOf, type Action } from './review'

const methods = [{ code: 'rakuten_card', label: '楽天カード' }]
const ch = (id: number, occurredOn = '2026-10-10', amount = 2640): StatementRow => ({ id, occurredOn, description: '楽天ブックス', cardUser: '本人', amount })
const ex = (id: number, occurredOn = '2026-10-10', amount = 2640): Expense => ({ id, occurredOn, storeName: '本屋', paymentMethod: 'rakuten_card', amount })

describe('確かめるカード(表 L の項目ごと)', () => {
  it('L1: 候補ごとに「A と紐づける」、探す、「どれでもない」。日付の違う候補は日付に印', () => {
    const c = cardOf({ type: 'row_candidates', statementRow: ch(1), candidates: [ex(7, '2026-10-08'), ex(8)] }, methods)
    expect(c).toMatchObject({ key: 'row:1', row: 'L1', question: 'この明細は、どの支出の分?' })
    expect(c.records.map((r) => [r.label, r.diffDate ?? false])).toEqual([
      ['明細', false],
      ['候補 A', true],
      ['候補 B', false],
    ])
    expect(c.why).toBe('同じ額で日付の近い支出が 2 件あります。通販は発送の日に載ることがあります。')
    expect(c.actions).toEqual([
      { kind: 'link', statementRowId: 1, expenseId: 7, label: 'A と紐づける' },
      { kind: 'link', statementRowId: 1, expenseId: 8, label: 'B と紐づける' },
      { kind: 'search', by: { statementRow: 1 }, label: 'ほかの支出を探す' },
      { kind: 'none', statementRowId: 1, label: 'どれでもない' },
    ])
  })
  it('L2: 行が 1 つなら「1 つにまとめる」。「別の買い物」は並んだ組を全部拒否', () => {
    const c = cardOf({ type: 'merge_candidates', expense: ex(5), statementRows: [ch(2)] }, methods)
    expect(c.row).toBe('L2')
    expect(c.actions).toEqual([
      { kind: 'link', statementRowId: 2, expenseId: 5, label: '1 つにまとめる' },
      { kind: 'reject', pairs: [{ statementRowId: 2, expenseId: 5 }], label: '別の買い物' },
    ])
    const two = cardOf({ type: 'merge_candidates', expense: ex(5), statementRows: [ch(2), ch(3, '2026-10-11')] }, methods)
    expect(two.actions.map((a) => a.label)).toEqual(['10/10 の明細とまとめる', '10/11 の明細とまとめる', '別の買い物'])
    // 日付の違う明細データと支出の行に印
    expect(two.records.map((r) => r.diffDate ?? false)).toEqual([false, true, true])
  })
  it('L3: 決済方法の名前を出し、確認済み・探す・直す。重複の疑いがあれば行ごとに「別の買い物」', () => {
    const c = cardOf({ type: 'no_statement', expense: ex(5), duplicateSuspects: [ch(9)] }, methods)
    expect(c.row).toBe('L3')
    expect(c.why).toBe('支払いは楽天カードですが、取り込んだ明細にありません。同じ額の明細が別の支出に紐づけられています(二重に入れたかもしれません)。')
    expect(c.actions.map((a) => a.kind)).toEqual(['ackNoStatement', 'search', 'edit', 'reject'])
  })
  it('L4: 差の大きさを問いにし、「¥X のまま確認済み」・直す・行ごとに外す', () => {
    const c = cardOf({ type: 'diff', expense: ex(5, '2026-10-14', 5000), diff: -150, statementRows: [ch(4, '2026-10-14', 4850)] }, methods)
    expect(c).toMatchObject({ key: 'diff:5', row: 'L4', question: '金額が ¥150 違います' })
    expect(c.actions.map((a) => a.label)).toEqual(['¥5,000 のまま確認済み', 'レシートを直す', '別の買い物'])
  })
})

describe('確かめの小窓の文', () => {
  it('決まる操作(紐づける・別の買い物・どれでもない・確認済み 2 つ)には文があり、画面を移るだけの操作(直す・探す)には無い', () => {
    const decided: Action[] = [
      { kind: 'link', statementRowId: 1, expenseId: 2, label: 'A と紐づける' },
      { kind: 'reject', pairs: [{ statementRowId: 1, expenseId: 2 }], label: '別の買い物' },
      { kind: 'none', statementRowId: 1, label: 'どれでもない' },
      { kind: 'ackNoStatement', expenseId: 2, label: 'カードで合っている(確認済み)' },
      { kind: 'ackDiff', expenseId: 2, diff: 1, label: '¥100 のまま確認済み' },
    ]
    for (const a of decided) expect(confirmOf(a)?.title).toMatch(/\?$/)
    expect(confirmOf({ kind: 'edit', expenseId: 2, label: '直す' })).toBeNull()
    expect(confirmOf({ kind: 'search', by: { statementRow: 1 }, label: '探す' })).toBeNull()
  })
})
