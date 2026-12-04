// 家族の ToDo の決まった値。正本: docs/仕様/要求.md「家族の ToDo」・docs/仕様/見た目.md §6
// 画面(src/)と口(worker/)の両方が読む。依存を持たない。カテゴリは表 todos の CHECK と同じ値(test/schema.test.ts が一致を確かめる)

/** カテゴリ(買い物・手続き・家事・おでかけ・その他)。並びは画面の絞り込みとシートの並び */
export const TODO_CATEGORIES = ['shop', 'paper', 'chore', 'out', 'other'] as const
export type TodoCategory = (typeof TODO_CATEGORIES)[number]

/** カテゴリの名前(画面に出す) */
export const TODO_CATEGORY_LABELS: Record<TodoCategory, string> = { shop: '買い物', paper: '手続き', chore: '家事', out: 'おでかけ', other: 'その他' }

/** やることの長さの上限(字) */
export const TODO_TITLE_MAX = 100

/** 詳細の長さの上限(字。表 todos の CHECK と同じ) */
export const TODO_MEMO_MAX = 1000

/** 完了したものを「完了」に出す時間(見た目.md 表 TF の TF2・TF3。2026-12-03 利用者「残すのは24時間でよい」) */
export const TODO_DONE_SHOWN_MS = 24 * 60 * 60 * 1000

/** 通知する時刻: 今すぐ(null)・過去の時刻なら足した時刻(設計 §4.18)。口が保存する値と、画面が保存の前に出す値の両方に使う */
export const todoNotifyAt = (at: string | null, now: string) => (at !== null && at > now ? at : now)

/** 開いている画面への知らせ(WebSocket の文字。中身は送らない = 受けたらホームを読み直す) */
export const TODO_LIVE_MESSAGE = 'todos'

/** 1 つの ToDo の通知の宛先の上限(家族の人数より十分大きい) */
export const TODO_RECIPIENTS_MAX = 20
