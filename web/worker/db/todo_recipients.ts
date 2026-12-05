// 家族の ToDo の完了したら知らせる人(todo_recipients)。正本: docs/仕様/要求.md「家族の ToDo」
import { write } from './run'

/** 宛先を入れる(同じ人を 2 回渡しても 1 行) */
export const insertTodoRecipients = write('INSERT INTO todo_recipients (todo_id, user_id) SELECT DISTINCT ?, value FROM json_each(?)', (todoId: number, userIds: number[]) => [
  todoId,
  JSON.stringify(userIds),
])
