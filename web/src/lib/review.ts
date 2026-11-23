// 確かめる画面のカード(表 L の項目 → 問い・並べる記録・理由・操作)。正本: データと照合 表 L・§4.9
import type { Res } from '../../shared/contracts'
import { shortDate, yen } from './format'

export type ReviewResponse = Res<'GET /api/review'>
export type ReviewItem = ReviewResponse['items'][number]
export type StatementRow = Extract<ReviewItem, { type: 'row_candidates' }>['statementRow']
export type Expense = Extract<ReviewItem, { type: 'row_candidates' }>['candidates'][number]

export type Action =
  | { kind: 'link'; statementRowId: number; expenseId: number; label: string }
  | { kind: 'reject'; pairs: { statementRowId: number; expenseId: number }[]; label: string }
  | { kind: 'none'; statementRowId: number; label: string }
  | { kind: 'ackNoStatement'; expenseId: number; label: string }
  | { kind: 'ackDiff'; expenseId: number; diff: number; label: string }
  | { kind: 'edit'; expenseId: number; label: string }
  | { kind: 'search'; by: { statementRow: number } | { expense: number }; label: string }

export type Record = { label: string; date: string; name: string; amount: string; diffDate?: boolean; diffAmount?: boolean; faint?: boolean }
export type Card = { key: string; row: 'L1' | 'L2' | 'L3' | 'L4'; question: string; records: Record[]; why: string; actions: Action[] }

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const statementRowRecord = (label: string, c: StatementRow, over: Partial<Record> = {}): Record => ({ label, date: shortDate(c.occurredOn), name: c.description, amount: yen(c.amount), ...over })
const expenseRecord = (label: string, e: Expense, over: Partial<Record> = {}): Record => ({
  label,
  date: shortDate(e.occurredOn),
  name: e.storeName || '店名なし',
  amount: yen(e.amount),
  ...over,
})

export function cardOf(item: ReviewItem, methods: { code: string; label: string }[]): Card {
  switch (item.type) {
    case 'row_candidates': {
      const { statementRow, candidates } = item
      const n = candidates.length
      return {
        key: `row:${statementRow.id}`,
        row: 'L1',
        question: 'この明細は、どの支出の分?',
        records: [
          statementRowRecord('明細', statementRow),
          ...candidates.map((p, i) => expenseRecord(`候補 ${LETTERS[i] ?? i + 1}`, p, { diffDate: p.occurredOn !== statementRow.occurredOn })),
        ],
        why: `同じ額で日付の近い支出${n > 1 ? `が ${n} 件あります` : 'です'}。通販は発送の日に載ることがあります。`,
        actions: [
          ...candidates.map((p, i): Action => ({ kind: 'link', statementRowId: statementRow.id, expenseId: p.id, label: `${LETTERS[i] ?? i + 1} と紐づける` })),
          { kind: 'search', by: { statementRow: statementRow.id }, label: 'ほかの支出を探す' },
          { kind: 'none', statementRowId: statementRow.id, label: 'どれでもない' },
        ],
      }
    }
    case 'merge_candidates': {
      const { expense, statementRows } = item
      return {
        key: `merge:${expense.id}`,
        row: 'L2',
        question: '明細データから作った支出に、レシートが来ました',
        records: [
          ...statementRows.map((c) => statementRowRecord('未登録', c, { diffDate: c.occurredOn !== expense.occurredOn })),
          expenseRecord('支出', expense, { diffDate: statementRows.some((c) => c.occurredOn !== expense.occurredOn) }),
        ],
        why: '同じ額の明細データから作った支出があります。1 つにまとめると、商品と商品カテゴリが付きます。',
        actions: [
          ...statementRows.map(
            (c): Action => ({ kind: 'link', statementRowId: c.id, expenseId: expense.id, label: statementRows.length > 1 ? `${shortDate(c.occurredOn)} の明細とまとめる` : '1 つにまとめる' }),
          ),
          { kind: 'reject', pairs: statementRows.map((c) => ({ statementRowId: c.id, expenseId: expense.id })), label: '別の買い物' },
        ],
      }
    }
    case 'no_statement': {
      const { expense, duplicateSuspects } = item
      const method = methods.find((m) => m.code === expense.paymentMethod)?.label ?? expense.paymentMethod
      return {
        key: `none:${expense.id}`,
        row: 'L3',
        question: 'カードで払いましたか?',
        records: [
          { label: '明細', date: '—', name: '見つからない', amount: '—', faint: true },
          expenseRecord('支出', expense),
          ...duplicateSuspects.map((c) => statementRowRecord('似た明細', c)),
        ],
        why:
          `支払いは${method}ですが、取り込んだ明細にありません。` +
          (duplicateSuspects.length > 0 ? '同じ額の明細が別の支出に紐づけられています(二重に入れたかもしれません)。' : ''),
        actions: [
          { kind: 'ackNoStatement', expenseId: expense.id, label: 'カードで合っている(確認済み)' },
          { kind: 'search', by: { expense: expense.id }, label: '明細データを探して足す' },
          { kind: 'edit', expenseId: expense.id, label: '決済方法を直す' },
          ...duplicateSuspects.map((c): Action => ({ kind: 'reject', pairs: [{ statementRowId: c.id, expenseId: expense.id }], label: `${shortDate(c.occurredOn)} の似た明細とは別の買い物` })),
        ],
      }
    }
    case 'diff': {
      const { expense, statementRows, diff } = item
      return {
        key: `diff:${expense.id}`,
        row: 'L4',
        question: `金額が ${yen(Math.abs(diff))} 違います`,
        records: [...statementRows.map((c) => statementRowRecord('明細', c, { diffAmount: true })), expenseRecord('支出', expense, { diffAmount: true })],
        why: 'ポイントで一部を払ったときは、レシートの額のままで大丈夫です。',
        actions: [
          { kind: 'ackDiff', expenseId: expense.id, diff, label: `${yen(expense.amount)} のまま確認済み` },
          { kind: 'edit', expenseId: expense.id, label: 'レシートを直す' },
          ...statementRows.map(
            (c): Action => ({ kind: 'reject', pairs: [{ statementRowId: c.id, expenseId: expense.id }], label: statementRows.length > 1 ? `${shortDate(c.occurredOn)} の明細は別の買い物` : '別の買い物' }),
          ),
        ],
      }
    }
  }
}

/** 押すとすぐ決まる操作の確かめの小窓の文(2026-11-17 ユーザー回答: 全部の操作の前に確かめる)。直す・探すは画面を移るだけなので null */
export function confirmOf(a: Action): { title: string; body: string } | null {
  switch (a.kind) {
    case 'link':
      return { title: '明細データと支出を紐づけますか?', body: '同じ買い物として記録し、カードで確認済みにします。間違えたときは、支出を直す画面の「この明細とは別の買い物」で外せます。' }
    case 'reject':
      return { title: '別の買い物にしますか?', body: 'この明細データと支出は紐づけず、この組をまた候補に出しません。明細データは「未登録」の支出になります。' }
    case 'none':
      return { title: 'どの支出とも紐づけませんか?', body: '並んだ候補はどれもこの明細データと紐づけず、また候補に出しません。明細データは「未登録」の支出になります。' }
    case 'ackNoStatement':
      return { title: 'カードで合っていると確認しますか?', body: '明細に無いままでよいとして、一覧から消します。' }
    case 'ackDiff':
      return { title: 'この額のまま確認済みにしますか?', body: '支出の額はレシートのままにします。差がまた変わったら、もう一度出ます。' }
    case 'edit':
    case 'search':
      return null
  }
}
