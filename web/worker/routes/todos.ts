// 家族の ToDo の口。正本: docs/仕様/要求.md「家族の ToDo」・docs/仕様/見た目.md §6
// 書いた後に c.var.afterTodosWrite を呼ぶ(世帯の DO が、完了になった ToDo の通知を送り、開いている画面へ知らせる。worker/household-store.ts)
import { Hono } from 'hono'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { createTodoBody, todoDoneBody, updateTodoBody } from '../../shared/contracts/inputs'
import { ok, transact } from '../db/run'
import { deleteTodo, insertTodo, setTodoDone, todoDoneAt, updateTodo } from '../db/todos'
import { insertTodoRecipients } from '../db/todo_recipients'
import { members } from '../db/users'
import { jsonBody } from '../http/json'

/** 断りの状態の番号 */
const STATUS = { not_found: 404, unknown_member: 400 } as const

export const todos = new Hono<AppEnv>()

// 足す。完了したら知らせる人(notifyTo。空 = 知らせない)を同じ tx で書く
todos.post('/', async (c) => {
  const parsed = await jsonBody(c, createTodoBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { notifyTo, ...fields } = parsed.data
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    if (notifyTo.length > 0) {
      const known = new Set(t.all(members()).map((m) => m.id))
      if (!notifyTo.every((id) => known.has(id))) return t.refuse('unknown_member')
    }
    const [inserted] = t.run(insertTodo(fields, user, now))
    if (notifyTo.length > 0) t.run(insertTodoRecipients(inserted.lastRowId, notifyTo))
    return ok(inserted.lastRowId)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(null)
  return c.json({ id: r.value }, 201)
})

// やること・カテゴリ・期限・優先・詳細を直す(完了したら知らせる人は変えない)
todos.patch('/:id{[0-9]+}', async (c) => {
  const parsed = await jsonBody(c, updateTodoBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(updateTodo(id, parsed.data, now))
    return res.changes === 0 ? t.refuse('not_found') : ok(id)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(null)
  return c.json({ id: r.value })
})

// 完了にする・戻す。まだ → 完了になったときだけ、完了の通知を送る(表 TT。既に完了のものをもう一度完了にしても送らない)
todos.put('/:id{[0-9]+}/done', async (c) => {
  const parsed = await jsonBody(c, todoDoneBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const { done } = parsed.data
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const before = t.first(todoDoneAt(id))
    if (!before) return t.refuse('not_found')
    t.run(setTodoDone(id, done, user, now))
    return ok(done && before.done_at === null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(r.value ? id : null)
  return c.json({ id })
})

// 消す(確かめず、戻せない = 2026-12-03 利用者の決定)
todos.delete('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(deleteTodo(id))
    return res.changes === 0 ? t.refuse('not_found') : ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(null)
  return c.body(null, 204)
})
