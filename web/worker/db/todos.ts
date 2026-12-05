// 家族の ToDo(todos)。正本: docs/仕様/要求.md「家族の ToDo」・docs/仕様/見た目.md §6 表 TF
import { z } from 'zod'
import { flag, int, text, textOrNull } from './columns'
import { read, write } from './run'
import { TODO_CATEGORIES } from '../../shared/todos'

type TodoFields = { title: string; category: string; dueOn: string | null; priority: boolean; memo: string | null }

/** ToDo を足す(完了したら知らせる人は todo_recipients に入れる) */
export const insertTodo = write(
  `INSERT INTO todos (title, category, due_on, priority, memo, created_at, created_by, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  (f: TodoFields, userId: number, now: string) => [f.title, f.category, f.dueOn, f.priority ? 1 : 0, f.memo, now, userId, now],
)

/** やること・カテゴリ・期限・優先・詳細を直す(完了したら知らせる人は変えない = 足すときだけ) */
export const updateTodo = write('UPDATE todos SET title = ?, category = ?, due_on = ?, priority = ?, memo = ?, updated_at = ? WHERE id = ?', (id: number, f: TodoFields, now: string) => [
  f.title,
  f.category,
  f.dueOn,
  f.priority ? 1 : 0,
  f.memo,
  now,
  id,
])

/** 完了か(無い ToDo は行が無い。完了の口が、まだ → 完了になったかを決める = 表 TT) */
export const todoDoneAt = read('SELECT done_at FROM todos WHERE id = ?', z.strictObject({ done_at: textOrNull }), (id: number) => [id])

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
  `SELECT id, title, category, due_on, priority, memo, created_at, done_at FROM todos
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
  }),
  (doneCutoff: string) => [doneCutoff],
)
