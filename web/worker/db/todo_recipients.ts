// 家族の ToDo の通知の宛先(todo_recipients)。正本: docs/仕様/要求.md「家族の ToDo」
import { write } from './run'

/** 取り消した通知の宛先を消す(表 TT の TT4) */
export const deleteTodoRecipients = write('DELETE FROM todo_recipients WHERE todo_id IN (SELECT value FROM json_each(?))', (todoIds: number[]) => [JSON.stringify(todoIds)])

/** 宛先を入れる(同じ人を 2 回渡しても 1 行) */
export const insertTodoRecipients = write('INSERT INTO todo_recipients (todo_id, user_id) SELECT DISTINCT ?, value FROM json_each(?)', (todoId: number, userIds: number[]) => [
  todoId,
  JSON.stringify(userIds),
])
