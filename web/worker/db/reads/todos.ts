// 家族の ToDo の読み(2 つ以上の表に触れるもの)。ホームの口と ToDo の通知が使う。正本: docs/仕様/要求.md「家族の ToDo」
import { z } from 'zod'
import { flag, int, text } from '../columns'
import { read } from '../run'

/** 画面に出す ToDo の通知の宛先(完了が cutoff より前のものは除く = shownTodos と同じ条件) */
export const shownTodoRecipients = read(
  `SELECT r.todo_id, r.user_id FROM todo_recipients r JOIN todos t ON t.id = r.todo_id
   WHERE t.done_at IS NULL OR t.done_at > ? ORDER BY r.todo_id, r.user_id`,
  z.strictObject({ todo_id: int, user_id: int }),
  (doneCutoff: string) => [doneCutoff],
)

/** 家族(利用者の id の順)と、通知を受け取れるか(購読が 1 つ以上ある) */
export const todoMembers = read(
  `SELECT u.id, u.display_name, EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = u.id) AS can_notify FROM users u ORDER BY u.id`,
  z.strictObject({ id: int, display_name: text, can_notify: flag }),
)

/** 送る ToDo の宛先の購読と、足した人の名前(通知の本文) */
export const todoNoticeTargets = read(
  `SELECT r.todo_id, s.id AS subscription_id, s.endpoint, s.p256dh, s.auth, u.display_name AS from_name
   FROM todo_recipients r
   JOIN push_subscriptions s ON s.user_id = r.user_id
   JOIN todos t ON t.id = r.todo_id
   JOIN users u ON u.id = t.created_by
   WHERE r.todo_id IN (SELECT value FROM json_each(?)) ORDER BY r.todo_id, s.id`,
  z.strictObject({ todo_id: int, subscription_id: int, endpoint: text, p256dh: text, auth: text, from_name: text }),
  (todoIds: number[]) => [JSON.stringify(todoIds)],
)
