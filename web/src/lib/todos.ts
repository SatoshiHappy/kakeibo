// 家族の ToDo の並び・絞り込み・ページ・文言(画面が応答から作る規則)。正本: docs/仕様/見た目.md §6 の表 TO・表 TF・表 TP
import { shortDate, weekdayName } from './format'
import { TODO_CATEGORY_LABELS, type TodoCategory } from '../../shared/todos'
import type { HomeResponse } from './home'

export type Todo = HomeResponse['todos'][number]
export type Member = HomeResponse['members'][number]

/** 1 ページの件数(表 TP) */
export const TODO_PAGE_SIZE = 5

/** 表 TO: 優先 → 期限(無しは後)→ 足した時刻 → 番号 */
export function compareTodos(a: Todo, b: Todo): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1
  if (a.dueOn !== b.dueOn) {
    if (a.dueOn === null) return 1
    if (b.dueOn === null) return -1
    return a.dueOn < b.dueOn ? -1 : 1
  }
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id - b.id
}

/**
 * 表 TF(TF3 = 完了から 24 時間以上は口が返さない): 絞り込み(null = なし)に合うものを、まだの一覧(表 TO の順)と完了の欄(完了の新しい順)に分ける
 */
export function todoView(todos: readonly Todo[], filter: TodoCategory | null): { open: Todo[]; done: Todo[] } {
  const shown = todos.filter((t) => filter === null || t.category === filter)
  return {
    open: shown.filter((t) => t.doneAt === null).sort(compareTodos),
    done: shown
      .filter((t) => t.doneAt !== null)
      .sort((a, b) => ((a.doneAt ?? '') < (b.doneAt ?? '') ? 1 : (a.doneAt ?? '') > (b.doneAt ?? '') ? -1 : b.id - a.id)),
  }
}

/** 表 TP: 0 件 = 空(TP1)・1〜5 件 = 縦(TP2)・6 件以上 = 5 件ずつのページ(TP3) */
export function todoPages(open: readonly Todo[]): { kind: 'empty' } | { kind: 'list'; items: Todo[] } | { kind: 'pages'; pages: Todo[][] } {
  if (open.length === 0) return { kind: 'empty' }
  if (open.length <= TODO_PAGE_SIZE) return { kind: 'list', items: [...open] }
  const pages: Todo[][] = []
  for (let i = 0; i < open.length; i += TODO_PAGE_SIZE) pages.push(open.slice(i, i + TODO_PAGE_SIZE))
  return { kind: 'pages', pages }
}

/** ホームを開いたときの絞り込み(2026-12-03 利用者「デフォルトは買い物で抽出」) */
export const TODO_FIRST_FILTER: TodoCategory = 'shop'

/** 足す・直すで保存した後の絞り込み(見た目.md 表 TG)。保存したものが絞り込みで隠れるなら外す */
export const filterAfterSave = (filter: TodoCategory | null, saved: TodoCategory): TodoCategory | null => (filter === null || filter === saved ? filter : null)

/** 何もないときの文(表 TP の TP1。絞り込み中はカテゴリの名前) */
export const emptyText = (filter: TodoCategory | null) => (filter === null ? 'やることはありません' : `${TODO_CATEGORY_LABELS[filter]}の ToDo はありません`)

/** 12/15(火) */
export const dayLabel = (date: string) => `${shortDate(date)}(${weekdayName(date)})`

/** 期限を過ぎたか(今日はまだ過ぎていない) */
export const isOverdue = (dueOn: string, today: string) => dueOn < today

/** 通知の行: 「完了時に夫・妻に通知」(完了したら知らせる人の名前を家族の順に。家族に居ない id は出さない = 誰も居なければ null。2026-12-05 モック承認「文言は「完了時に通知」でいいよ」) */
export function notifyText(notifyTo: readonly number[], members: readonly Member[]): string | null {
  const names = members.filter((m) => notifyTo.includes(m.id)).map((m) => m.name)
  return names.length > 0 ? `完了時に${names.join('・')}に通知` : null
}
