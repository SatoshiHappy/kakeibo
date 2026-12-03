// ホームの口(1 つの画面は API 1 回。基盤 §2.3)。正本: docs/設計/データと照合.md §4.5
import { Hono } from 'hono'
import { matchWindowDays } from '../services/reconcile'
import { soonOrder, type StockStatus } from '../domain/stock'
import { month } from '../../shared/contracts/inputs'
import { draftCount } from '../db/reads/home'
import { transactOk } from '../db/run'
import { jstDate, nowIso } from '../../shared/dates'
import type { AppEnv } from '../types'
import { itemCategoryAmounts } from '../services/itemCategories'
import { reviewItems } from '../services/review'
import { readAccount } from '../services/account'
import { stockOverview } from '../services/stock'
import { must } from '../../shared/must'
import { TODO_DONE_SHOWN_MS } from '../../shared/todos'
import { shownTodos } from '../db/todos'
import { shownTodoRecipients, todoMembers } from '../db/reads/todos'

export const home = new Hono<AppEnv>()

home.get('/', async (c) => {
  const m = month.safeParse(c.req.query('month'))
  if (!m.success) return c.json({ error: 'invalid_month' }, 400)
  const thisMonth = jstDate().slice(0, 7)
  const w = matchWindowDays(c.env)
  const now = new Date()
  const doneCutoff = nowIso(new Date(now.getTime() - TODO_DONE_SHOWN_MS))
  const { itemCategories, drafts, review, stock, acct, todoRows, recipients, people } = transactOk(c.var.db, (t) => ({
    itemCategories: itemCategoryAmounts(t, { start: `${m.data}-01`, months: 1 }, m.data),
    drafts: t.first(draftCount()),
    review: reviewItems(t, w),
    stock: stockOverview(t, now),
    // 口座の内訳(表 AB): 今月を見ているときだけ読む
    acct: m.data === thisMonth ? readAccount(t) : null,
    // 家族の ToDo(表 TF の TF3 = 完了から 24 時間以上は読まない)
    todoRows: t.all(shownTodos(doneCutoff)),
    recipients: t.all(shownTodoRecipients(doneCutoff)),
    people: t.all(todoMembers()),
  }))
  const me = c.get('user').id
  const soon = stock.filter((s): s is typeof s & { status: StockStatus } => s.status?.state === 'soon').sort((a, b) => soonOrder(a, b))
  return c.json({
    month: m.data,
    itemCategories,
    draftCount: must(drafts, 'COUNT は 1 行を返す').n,
    reviewCount: review.length,
    account: acct,
    stockSoon: soon.map((s) => ({ id: s.id, name: s.name, quantity: s.quantity, forecast: s.status.forecast })),
    todos: todoRows.map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      dueOn: r.due_on,
      priority: r.priority === 1,
      createdAt: r.created_at,
      doneAt: r.done_at,
      notify:
        r.notify_at === null
          ? null
          : { to: recipients.filter((x) => x.todo_id === r.id).map((x) => x.user_id), at: r.notify_at, sent: r.notified_at !== null },
    })),
    members: people.map((p) => ({ id: p.id, name: p.display_name, isMe: p.id === me, canNotify: p.can_notify === 1 })),
  })
})
