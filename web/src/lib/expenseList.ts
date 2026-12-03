// 一覧の画面の計算(DOM を使わない)。正本: データと照合 §4.8・表 W
import { kindRule } from '../../shared/kinds'
import { homeRows, type ItemCategoryAmount } from './itemCategories'
import { ORIGIN_RULES, type OriginCode } from '../../shared/origins'
export type ListItemCategory = { id: number; name: string; kind: string; retired: boolean; systemRole: string | null }
export type ListPaymentMethod = { code: string; label: string; statementExpected: boolean }
export type ListExpense = {
  id: number
  origin: OriginCode
  receiptId: number | null
  occurredOn: string
  storeName: string
  paymentMethod: string
  /** 支払元が人の財布なら、その財布(表 PF) */
  fromAssetId: number | null
  registeredBy: string
  amount: number
  statementRowCount: number
  diff: number | null
  /** 「明細に無い」を確認済みにした(表 A-2 の 5 行) */
  noStatementAcked: boolean
  /** 「このまま」にした差(表 A-3 の 2 行)。無ければ null */
  acceptedDiff: number | null
  /** 毎月決まった支出から自動で作った(データと照合 §1.17) */
  recurring: boolean
  itemCategoryIds: number[]
}
export type ListResponse = {
  expenses: ListExpense[]
  itemCategories: ListItemCategory[]
  paymentMethods: ListPaymentMethod[]
  wallets: { id: number; name: string }[]
  amounts: ItemCategoryAmount[]
}

/** 一覧の右上: 変動費(ホームの合計と同じ = 表 H)と特別費(推移の特別費の列と同じ印 = 表 M の extraColumn)。固定費は出さない(2026-12-03 利用者「固定費はマスタで把握するから特別費だけでいい」) */
export function listHead(amounts: ItemCategoryAmount[]): { variable: number; extra: number } {
  return {
    variable: homeRows(amounts).variableTotal,
    extra: amounts.filter((c) => kindRule(c.kind).extraColumn).reduce((a, c) => a + c.amount, 0),
  }
}

export type Mark = { row: 'W1' | 'W2' | 'W3' | 'W4' | 'W5' | 'W6' | 'W7'; label: string | null }

/** 表 W: 行の印 */
export function rowMark(e: ListExpense, methods: ListPaymentMethod[]): Mark {
  if (!ORIGIN_RULES[e.origin].byPerson) return { row: 'W5', label: '未登録' }
  if (e.statementRowCount > 0) {
    if (e.diff === 0) return { row: 'W3', label: '明細と一致' }
    return e.acceptedDiff === e.diff ? { row: 'W7', label: '差を確認済み' } : { row: 'W4', label: '差あり' }
  }
  const expected = methods.find((m) => m.code === e.paymentMethod)?.statementExpected ?? false
  if (!expected) return { row: 'W2', label: null }
  return e.noStatementAcked ? { row: 'W6', label: '確認済み(明細なし)' } : { row: 'W1', label: '明細待ち' }
}

export type Filter = 'all' | 'fixed' | 'uncategorized' | 'waiting'

/** 絞り込みに当たるか(§4.8) */
export function matches(f: Filter, e: ListExpense, data: ListResponse): boolean {
  const cat = new Map(data.itemCategories.map((c) => [c.id, c]))
  switch (f) {
    case 'all':
      return true
    case 'fixed':
      return e.itemCategoryIds.some((id) => {
        const c = cat.get(id)
        return c !== undefined && kindRule(c.kind).fixedLine
      })
    case 'uncategorized':
      return e.itemCategoryIds.some((id) => cat.get(id)?.systemRole === 'uncategorized')
    case 'waiting':
      return rowMark(e, data.paymentMethods).row === 'W1'
  }
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土']

/** 11月15日(日) */
export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日(${WEEK[d.getUTCDay()]})`
}

/** 日ごとにまとめる(口の並び = 新しい日から。日の合計つき) */
export function byDay(expenses: ListExpense[]): { date: string; total: number; expenses: ListExpense[] }[] {
  const days: { date: string; total: number; expenses: ListExpense[] }[] = []
  for (const e of expenses) {
    const last = days.at(-1)
    if (last && last.date === e.occurredOn) {
      last.expenses.push(e)
      last.total += e.amount
    } else days.push({ date: e.occurredOn, total: e.amount, expenses: [e] })
  }
  return days
}
