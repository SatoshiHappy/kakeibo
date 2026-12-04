// 家族の ToDo(todos)。正本: docs/仕様/要求.md「家族の ToDo」・docs/仕様/見た目.md §6 表 TF
import { z } from 'zod'
import { flag, int, text, textOrNull } from './columns'
import { read, write } from './run'
import { TODO_CATEGORIES } from '../../shared/todos'

type TodoFields = { title: string; category: string; dueOn: string | null; priority: boolean; memo: string | null }

/** ToDo を足す。notifyAt = 通知する時刻(しないなら null。送るのは後の判定 = notify.ts の deliverTodoNotices) */
export const insertTodo = write(
  `INSERT INTO todos (title, category, due_on, priority, memo, created_at, created_by, updated_at, notify_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (f: TodoFields, userId: number, now: string, notifyAt: string | null) => [f.title, f.category, f.dueOn, f.priority ? 1 : 0, f.memo, now, userId, now, notifyAt],
)

/** やること・カテゴリ・期限・優先・詳細を直す(通知は変えない = 通知は足すときだけ) */
export const updateTodo = write('UPDATE todos SET title = ?, category = ?, due_on = ?, priority = ?, memo = ?, updated_at = ? WHERE id = ?', (id: number, f: TodoFields, now: string) => [
  f.title,
  f.category,
  f.dueOn,
  f.priority ? 1 : 0,
  f.memo,
  now,
  id,
])

/** 完了にする・戻す。既に完了なら最初の完了の時刻と人を残す(同じ操作が 2 回来ても 24 時間の数え始めを動かさない) */
export const setTodoDone = write(
  `UPDATE todos SET
     done_at = CASE WHEN ? THEN coalesce(done_at, ?) ELSE NULL END,
     done_by = CASE WHEN ? THEN coalesce(done_by, ?) ELSE NULL END,
     updated_at = ?
   WHERE id = ?`,
  (id: number, done: boolean, userId: number, now: string) => [done ? 1 : 0, now, done ? 1 : 0, userId, now, id],
)

/** 消す(宛先も一緒に消える。戻せない) */
export const deleteTodo = write('DELETE FROM todos WHERE id = ?', (id: number) => [id])

/** 画面に出す ToDo(まだのものと、完了が cutoff より後のもの = 表 TF の TF3 を除く) */
export const shownTodos = read(
  `SELECT id, title, category, due_on, priority, memo, created_at, done_at, notify_at, notified_at FROM todos
   WHERE done_at IS NULL OR done_at > ? ORDER BY id`,
  z.strictObject({
    id: int,
    title: text,
    category: z.enum(TODO_CATEGORIES),
    due_on: textOrNull,
    priority: flag,
    memo: textOrNull,
    created_at: text,
    done_at: textOrNull,
    notify_at: textOrNull,
    notified_at: textOrNull,
  }),
  (doneCutoff: string) => [doneCutoff],
)

/** 時刻が来たのにまだ判定していない通知(完了したものも返す = 送らずに通知を取り消す。表 TT の TT4) */
export const dueTodoNotices = read(
  'SELECT id, title, created_by, done_at FROM todos WHERE notified_at IS NULL AND notify_at <= ? ORDER BY notify_at, id',
  z.strictObject({ id: int, title: text, created_by: int, done_at: textOrNull }),
  (now: string) => [now],
)

/** 送った印(表 TT の TT3) */
export const markTodosNotified = write('UPDATE todos SET notified_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND notified_at IS NULL', (ids: number[], now: string) => [
  now,
  JSON.stringify(ids),
])

/** 時刻に完了していた ToDo の通知を取り消す(表 TT の TT4。時刻を消す = 通知しない ToDo になる。宛先は todo_recipients の側で消す) */
export const cancelTodoNotices = write('UPDATE todos SET notify_at = NULL WHERE id IN (SELECT value FROM json_each(?)) AND notified_at IS NULL', (ids: number[]) => [
  JSON.stringify(ids),
])

/** まだ判定していない通知の一番早い時刻(無ければ null。Alarm を掛け直す) */
export const nextTodoNoticeAt = read('SELECT min(notify_at) AS at FROM todos WHERE notified_at IS NULL', z.strictObject({ at: textOrNull }))
