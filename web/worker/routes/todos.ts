// 家族の ToDo の口。正本: docs/仕様/要求.md「家族の ToDo」・docs/仕様/見た目.md §6
// 書いた後に c.var.afterTodosWrite を呼ぶ(世帯の DO が時刻の来た通知を送り = 今すぐの通知も同じ道、開いている画面へ知らせる。worker/household-store.ts)
import { Hono } from 'hono'
import { nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { createTodoBody, todoDoneBody, updateTodoBody } from '../../shared/contracts/inputs'
import { ok, transact } from '../db/run'
import { deleteTodo, insertTodo, setTodoDone, updateTodo } from '../db/todos'
import { insertTodoRecipients } from '../db/todo_recipients'
import { members } from '../db/users'
import { jsonBody } from '../http/json'
import { todoNotifyAt } from '../../shared/todos'

/** 断りの状態の番号 */
const STATUS = { not_found: 404, unknown_member: 400 } as const

export const todos = new Hono<AppEnv>()

// 足す。通知するなら、時刻(今すぐ・過去の時刻なら今)と宛先を同じ tx で書く
todos.post('/', async (c) => {
  const parsed = await jsonBody(c, createTodoBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const { notify, ...fields } = parsed.data
  const user = c.get('user').id
  const now = nowIso()
  const notifyAt = notify === null ? null : todoNotifyAt(notify.at, now)
  const r = transact(c.var.db, (t) => {
    if (notify !== null) {
      const known = new Set(t.all(members()).map((m) => m.id))
      if (!notify.to.every((id) => known.has(id))) return t.refuse('unknown_member')
    }
    const [inserted] = t.run(insertTodo(fields, user, now, notifyAt))
    if (notify !== null) t.run(insertTodoRecipients(inserted.lastRowId, notify.to))
    return ok(inserted.lastRowId)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(true)
  return c.json({ id: r.value }, 201)
})

// やること・カテゴリ・期限・優先を直す(通知は変えない)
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
  await c.var.afterTodosWrite(false)
  return c.json({ id: r.value })
})

// 完了にする・戻す
todos.put('/:id{[0-9]+}/done', async (c) => {
  const parsed = await jsonBody(c, todoDoneBody)
  if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
  const id = Number(c.req.param('id'))
  const user = c.get('user').id
  const now = nowIso()
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(setTodoDone(id, parsed.data.done, user, now))
    return res.changes === 0 ? t.refuse('not_found') : ok(id)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(false)
  return c.json({ id: r.value })
})

// 消す(確かめず、戻せない = 2026-12-03 利用者の決定)
todos.delete('/:id{[0-9]+}', async (c) => {
  const id = Number(c.req.param('id'))
  const r = transact(c.var.db, (t) => {
    const [res] = t.run(deleteTodo(id))
    return res.changes === 0 ? t.refuse('not_found') : ok(null)
  })
  if (!r.ok) return c.json({ error: r.error }, STATUS[r.error])
  await c.var.afterTodosWrite(false)
  return c.body(null, 204)
})
