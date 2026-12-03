// ホーム(見た目.md §6。正のモック = docs/work/2026120302_ホームの見た目とToDo/outputs/モック_ホーム.html。ずれた画面は不正)。
// 正本: データと照合 §4.5・表 H・表 AB、見た目.md の表 TH・表 TO・表 TF・表 TP、要求.md「家族の ToDo」
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { addDays, addMonths, jstDate, nowIso } from '../../shared/dates'
import { BALANCE_MAX } from '../../shared/account'
import { TODO_CATEGORIES, TODO_CATEGORY_LABELS, TODO_TITLE_MAX, todoNotifyAt, type TodoCategory } from '../../shared/todos'
import type { Body } from '../../shared/contracts'
import { Icon, type IconName } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { useModal } from '../components/useModal'
import { MonthArrows, Screen } from '../components/Shell'
import { useMonthParam, type MonthNav } from '../components/useMonthParam'
import { homeRows, type HomeRows } from '../lib/itemCategories'
import { shortDate, weekdayName, yen } from '../lib/format'
import type { HomeResponse } from '../lib/home'
import { heroView } from '../lib/hero'
import { dayLabel, emptyText, filterAfterSave, isOverdue, notifyAtOf, notifyText, TODO_FIRST_FILTER, todoPages, todoView, type Member, type Todo } from '../lib/todos'
import { useLiveTodos } from '../lib/live'
import { turnOnPush } from '../lib/push'
import { openCamera } from '../lib/camera'
import { api, queryClient, refetchAfterSave, useApiQuery } from '../lib/query'
import { accountAlerts, accountRows, type Account } from '../lib/account'
import { ApiError, BAR_ERROR_TEXT, pathOf, shownInBar } from '../lib/api'
import { parseYen } from '../lib/expenseForm'

/** ホームの応答は月ごとに残す。ToDo は月によらないので、保存の後は全部の月のホームを読み直す */
const homeQueries = { predicate: (x: { queryKey: readonly unknown[] }) => String(x.queryKey[0]).startsWith(pathOf('GET /api/home')) }
const refetchHome = () => refetchAfterSave(homeQueries)

/** カテゴリのアイコン(見た目.md §5) */
const CATEGORY_ICONS: Record<TodoCategory, IconName> = { shop: 'bag', paper: 'papers', chore: 'house', out: 'pin', other: 'dots' }

export function Home() {
  const nav = useMonthParam()
  const { month, thisMonth } = nav
  const q = useApiQuery('GET /api/home', { month })
  // ほかの家族が ToDo を書いたら読み直す(開いている間だけ。要求.md「家族の ToDo」のリアルタイム)。
  // 自分の保存の途中に来た知らせ(自分の書き込みの知らせを含む)は飛ばす(保存の後の読み直しが、その時点までの変更を読む)
  useLiveTodos(() => {
    if (queryClient.isMutating() === 0) void refetchHome()
  })
  return (
    <Screen label="ホーム" tabs top={null}>
      <div className="home">
        {q.data ? (
          <HomeBody data={q.data} nav={nav} isCurrent={month === thisMonth} />
        ) : (
          <>
            <Hero nav={nav} rows={null} />
            <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
          </>
        )}
      </div>
    </Screen>
  )
}

function HomeBody({ data, nav, isCurrent }: { data: HomeResponse; nav: MonthNav; isCurrent: boolean }) {
  const rows = homeRows(data.itemCategories)
  return (
    <>
      <Hero nav={nav} rows={rows} />
      <TodoCard todos={data.todos} members={data.members} month={nav.month} />
      <BudgetCard rows={rows} month={nav.month} />
      {/* 口座の内訳(表 AB)は今月だけ */}
      {isCurrent && <AccountPanel account={data.account} />}
      <StockCard data={data} />
      {/* 押すとすぐカメラを開き、撮る画面へ移る(フッターの「撮る」と同じ = lib/camera.ts) */}
      <Link className="main-btn" to="/capture" onClick={openCamera}>
        <Icon name="camera" />
        レシートを撮る
      </Link>
    </>
  )
}

/** 今日の日付の行(過ぎた月は月末で締めた日) */
function dateLine(month: string, isCurrent: boolean) {
  const day = isCurrent ? jstDate() : `${addMonths(month, 1)}-01`
  const shown = isCurrent ? day : addDays(day, -1)
  const text = `${Number(shown.slice(5, 7))}月${Number(shown.slice(8, 10))}日`
  return isCurrent ? `${text} ${weekdayName(shown)}曜日` : `${text} で締め`
}

/** 今月の面(表 TH)。薄緑の面の下の縁だけを波にする(見た目.md §4 の 1) */
function Hero({ nav, rows }: { nav: MonthNav; rows: HomeRows | null }) {
  const { month } = nav
  const isCurrent = month === nav.thisMonth
  const monthName = `${Number(month.slice(5, 7))}月`
  const h = rows && heroView({ used: rows.variableTotal, budget: rows.budgetTotal, isCurrent, monthName })
  return (
    <section className="hero" aria-label="今月">
      <div className="hdate">{dateLine(month, isCurrent)}</div>
      <div className="month-row">
        <MonthArrows {...nav}>
          <b>{monthName}</b>
        </MonthArrows>
      </div>
      {h && rows && (
        <>
          <div className="httl">{h.title}</div>
          <div className="restrow">
            <div className={`rest${h.over ? ' over' : ''}`}>
              {h.lead && <span className="ato">{h.lead}</span>}
              <span className="num">{yen(h.amount)}</span>
            </div>
            {h.perDay !== null && (
              <span className="perday num">
                {yen(h.perDay)}
                <small>/日</small>
              </span>
            )}
          </div>
          {h.meter !== null && (
            <div className="meter" aria-hidden="true">
              <i style={{ inlineSize: `${h.meter}%` }} />
            </div>
          )}
          <div className="used num">
            <span>
              使った {yen(rows.variableTotal)}
              {rows.budgetTotal > 0 && ` / 予算 ${yen(rows.budgetTotal)}`}
            </span>
            <Link to="/trend">推移 ›</Link>
          </div>
        </>
      )}
    </section>
  )
}

// ---- 家族の ToDo ----

type TodoInput = Body<'POST /api/todos'>
type TodoFields = Body<'PATCH /api/todos/:id'>

function todoError(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度してください。'
  if (e.status === 404) return 'その ToDo はもうありません(ほかの家族が消しました)。'
  return '保存できませんでした。もう一度してください。'
}

/** ToDo の保存(押した時点で画面に出し、失敗したら戻して知らせる = 基盤 §2.3)。ToDo は全部の月のホームにあるので、見ている月の応答を直す */
function useTodoActions(month: string, setError: (m: string | null) => void) {
  const qc = useQueryClient()
  const key = [pathOf('GET /api/home', { month })]
  const optimistic = async (f: (todos: Todo[]) => Todo[]) => {
    setError(null)
    await qc.cancelQueries(homeQueries)
    const before = qc.getQueryData<HomeResponse>(key)
    qc.setQueryData<HomeResponse>(key, (d) => d && { ...d, todos: f(d.todos) })
    return { before }
  }
  const settle = {
    onError: (e: unknown, _v: unknown, ctx: { before: HomeResponse | undefined } | undefined) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before)
      setError(todoError(e))
    },
    onSettled: refetchHome,
  }
  const add = useMutation({
    mutationFn: (b: TodoInput) => api.request('POST /api/todos', {}, b),
    onMutate: (b: TodoInput) => {
      const now = nowIso()
      const draft: Todo = {
        id: -Date.now(),
        title: b.title.trim(),
        category: b.category,
        dueOn: b.dueOn,
        priority: b.priority,
        createdAt: now,
        doneAt: null,
        notify: b.notify && { to: b.notify.to, at: todoNotifyAt(b.notify.at, now), sent: false },
      }
      return optimistic((ts) => [...ts, draft])
    },
    ...settle,
  })
  const update = useMutation({
    mutationFn: ({ id, b }: { id: number; b: TodoFields }) => api.request('PATCH /api/todos/:id', { id }, b),
    onMutate: ({ id, b }) => optimistic((ts) => ts.map((t) => (t.id === id ? { ...t, ...b, title: b.title.trim() } : t))),
    ...settle,
  })
  const done = useMutation({
    mutationFn: ({ id, value }: { id: number; value: boolean }) => api.request('PUT /api/todos/:id/done', { id }, { done: value }),
    onMutate: ({ id, value }) => optimistic((ts) => ts.map((t) => (t.id === id ? { ...t, doneAt: value ? (t.doneAt ?? nowIso()) : null } : t))),
    ...settle,
  })
  const remove = useMutation({
    mutationFn: (id: number) => api.request('DELETE /api/todos/:id', { id }),
    onMutate: (id) => optimistic((ts) => ts.filter((t) => t.id !== id)),
    ...settle,
  })
  return {
    add: (b: TodoInput) => add.mutate(b),
    update: (id: number, b: TodoFields) => update.mutate({ id, b }),
    setDone: (id: number, value: boolean) => done.mutate({ id, value }),
    remove: (id: number) => remove.mutate(id),
  }
}

/** チェックしてから一覧から外れるまで(取り消し線を見せてから流す。動きを減らす設定ではすぐ) */
const LEAVE_MS = 700

function TodoCard({ todos, members, month }: { todos: Todo[]; members: Member[]; month: string }) {
  const [filter, setFilter] = useState<TodoCategory | null>(TODO_FIRST_FILTER)
  const [showDone, setShowDone] = useState(false)
  const [leaving, setLeaving] = useState<ReadonlySet<number>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<{ editing: Todo | null } | null>(null)
  const actions = useTodoActions(month, setError)
  const view = todoView(todos, filter)
  const today = jstDate()
  const check = (t: Todo) => {
    if (leaving.has(t.id)) return
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) return actions.setDone(t.id, true)
    setLeaving((s) => new Set(s).add(t.id))
    setTimeout(() => {
      actions.setDone(t.id, true)
      setLeaving((s) => {
        const n = new Set(s)
        n.delete(t.id)
        return n
      })
    }, LEAVE_MS)
  }
  const row = (t: Todo) => (
    <TodoRow
      key={t.id}
      todo={t}
      members={members}
      today={today}
      checked={t.doneAt !== null || leaving.has(t.id)}
      leaving={leaving.has(t.id)}
      onCheck={(v) => (v ? check(t) : actions.setDone(t.id, false))}
      onEdit={() => setSheet({ editing: t })}
    />
  )
  const pages = todoPages(view.open)
  return (
    <section className="card" aria-labelledby="todo-h">
      <div className="chead">
        <h2 id="todo-h">家族の ToDo</h2>
        <div className={`filters${filter ? ' on' : ''}`} role="group" aria-label="カテゴリで絞り込む">
          {TODO_CATEGORIES.map((c) => (
            <button key={c} className="fbtn" type="button" data-cat={c} aria-pressed={filter === c} aria-label={`${TODO_CATEGORY_LABELS[c]}だけ出す`} onClick={() => setFilter((f) => (f === c ? null : c))}>
              <span>
                <Icon name={CATEGORY_ICONS[c]} size={18} />
              </span>
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {pages.kind === 'empty' ? (
        <p className="empty">{emptyText(filter)}</p>
      ) : pages.kind === 'list' ? (
        <ul className="dashlist">{pages.items.map(row)}</ul>
      ) : (
        <Pager pages={pages.pages.map((p) => p.map(row))} />
      )}
      <div className="cfoot dashtop">
        {view.done.length > 0 && (
          <button className="textbtn" type="button" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            完了 {view.done.length} 件 {showDone ? '︿' : '﹀'}
          </button>
        )}
        <button className="soft-btn add" type="button" onClick={() => setSheet({ editing: null })}>
          ＋ ToDo を足す
        </button>
      </div>
      {showDone && view.done.length > 0 && <ul className="dashlist donelist">{view.done.map(row)}</ul>}
      <TodoSheet
        state={sheet}
        members={members}
        defaultCategory={filter ?? 'shop'}
        onClose={() => setSheet(null)}
        onAdd={(b) => {
          setFilter((f) => filterAfterSave(f, b.category))
          actions.add(b)
        }}
        onUpdate={(id, b) => {
          setFilter((f) => filterAfterSave(f, b.category))
          actions.update(id, b)
        }}
        onRemove={actions.remove}
      />
    </section>
  )
}

/** 6 件以上: 5 件ずつのページを横にスワイプ(1 枚ずつ止まる)。下の点は今のページ(表 TP の TP3) */
function Pager({ pages }: { pages: React.ReactNode[][] }) {
  const [current, setCurrent] = useState(0)
  return (
    <>
      <div
        className="pager"
        tabIndex={0}
        aria-label="ToDo のページ"
        onScroll={(e) => setCurrent(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}
      >
        {pages.map((items, i) => (
          <ul key={i} className="dashlist" aria-label={`${i + 1} / ${pages.length}`}>
            {items}
          </ul>
        ))}
      </div>
      <div className="dots" aria-hidden="true">
        {pages.map((_, i) => (
          <i key={i} className={i === current ? 'on' : ''} />
        ))}
      </div>
    </>
  )
}

function TodoRow(props: { todo: Todo; members: Member[]; today: string; checked: boolean; leaving: boolean; onCheck: (v: boolean) => void; onEdit: () => void }) {
  const { todo: t, members, today } = props
  const done = t.doneAt !== null
  // 足した直後で、まだ保存の返事が無い行(仮の id は負)は押せない(id が決まる前に完了・直す・消すを送ると 404 になる)
  const saving = t.id < 0
  return (
    <li className={props.leaving ? 'leaving' : undefined} aria-busy={saving || undefined}>
      <div className="todo">
        <label className="tcheck">
          <input type="checkbox" checked={props.checked} disabled={saving} aria-label={`${t.title}を完了`} onChange={(e) => props.onCheck(e.currentTarget.checked)} />
        </label>
        <button className="tbody" type="button" disabled={saving} aria-label={`${t.title}を直す`} onClick={props.onEdit}>
          <span className="tt">
            <span className="tline">
              <span className="cat" data-cat={t.category} title={TODO_CATEGORY_LABELS[t.category]}>
                <Icon name={CATEGORY_ICONS[t.category]} size={14} />
              </span>
              {t.priority && !done && <span className="pri">優先</span>}
              <span className="ttext">{t.title}</span>
            </span>
            {t.notify && !done && (
              <span className="ntf num">
                <Icon name="bell" size={13} />
                {notifyText(t.notify, members)}
              </span>
            )}
          </span>
          {t.dueOn && <span className={`due num${!done && isOverdue(t.dueOn, today) ? ' over' : ''}`}>{dayLabel(t.dueOn)}</span>}
        </button>
      </div>
    </li>
  )
}

/** ToDo を足す・直すシート(下から出る)。直すときは通知を出さず、下に「この ToDo を消す」(確かめずに消す = 利用者の決定) */
/** シートとその中の入力の共通の props */
type TodoFormProps = {
  members: Member[]
  defaultCategory: TodoCategory
  onClose: () => void
  onAdd: (b: TodoInput) => void
  onUpdate: (id: number, b: TodoFields) => void
  onRemove: (id: number) => void
}

function TodoSheet({ state, ...props }: TodoFormProps & { state: { editing: Todo | null } | null }) {
  const ref = useModal(state !== null)
  const titleId = useId()
  return (
    <dialog ref={ref} className="tsheet" aria-labelledby={titleId} onClose={props.onClose} onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      {state && <TodoForm key={state.editing?.id ?? 'new'} {...props} editing={state.editing} titleId={titleId} />}
    </dialog>
  )
}

function TodoForm(props: TodoFormProps & { editing: Todo | null; titleId: string }) {
  const { editing, members } = props
  const me = members.find((m) => m.isMe)
  const [notify, setNotify] = useState(false)
  const [when, setWhen] = useState<'now' | 'at'>('now')
  const [at, setAt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pushNote, setPushNote] = useState<string | null>(null)
  const dueRef = useRef<HTMLInputElement>(null)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const title = String(f.get('title') ?? '').trim()
    if (!title) return setError('やることを入れてください。')
    const fields: TodoFields = {
      title,
      category: (TODO_CATEGORIES as readonly string[]).includes(String(f.get('category'))) ? (String(f.get('category')) as TodoCategory) : props.defaultCategory,
      dueOn: String(f.get('due') ?? '') || null,
      priority: f.get('priority') === 'on',
    }
    if (editing) {
      props.onUpdate(editing.id, fields)
      return props.onClose()
    }
    let n: TodoInput['notify'] = null
    if (notify) {
      const to = f.getAll('to').map(Number)
      if (to.length === 0) return setError('通知する人を選んでください。')
      const notifyAt = when === 'at' ? notifyAtOf(at) : null
      if (when === 'at' && notifyAt === null) return setError('通知する日時を入れてください。')
      n = { to, at: notifyAt }
    }
    props.onAdd({ ...fields, notify: n })
    props.onClose()
  }
  const enablePush = async () => {
    try {
      const s = await turnOnPush()
      setPushNote(s === 'on' ? 'この iPhone で受け取れるようにしました。' : s === 'denied' ? '通知が止められています。iPhone の設定アプリの「通知」で許可してください。' : '通知は、ホーム画面に追加したアプリで使えます。')
      if (s === 'on') await refetchHome()
    } catch (err) {
      console.error('push_enable_failed', err)
      setPushNote('通知を許可できませんでした。通信のある所でもう一度押してください。')
    }
  }
  useEffect(() => {
    if (when === 'at' && at === '') setAt(`${dueRef.current?.value || jstDate()}T09:00`)
  }, [when, at])
  return (
    <form onSubmit={submit} noValidate>
      <div className="grab" />
      <h2 id={props.titleId}>{editing ? 'ToDo を直す' : 'ToDo を足す'}</h2>
      <label className="tfield">
        <span>やること</span>
        <input name="title" type="text" maxLength={TODO_TITLE_MAX} defaultValue={editing?.title ?? ''} autoComplete="off" required />
      </label>
      <fieldset className="pick">
        <legend>カテゴリ</legend>
        {TODO_CATEGORIES.map((c) => (
          <label key={c} className="pchip">
            <input type="radio" name="category" value={c} defaultChecked={(editing?.category ?? props.defaultCategory) === c} />
            <span>
              <span className="cic" data-cat={c}>
                <Icon name={CATEGORY_ICONS[c]} size={16} />
              </span>
              {TODO_CATEGORY_LABELS[c]}
            </span>
          </label>
        ))}
      </fieldset>
      <label className="tfield">
        <span>期限(なくてもよい)</span>
        <input ref={dueRef} name="due" type="date" defaultValue={editing?.dueOn ?? ''} />
      </label>
      <label className="switch-row">
        <span>優先</span>
        <input name="priority" type="checkbox" role="switch" defaultChecked={editing?.priority ?? false} />
      </label>
      {!editing && (
        <>
          <label className="switch-row">
            <span>通知する</span>
            <input type="checkbox" role="switch" checked={notify} onChange={(e) => setNotify(e.currentTarget.checked)} />
          </label>
          {notify && (
            <>
              <fieldset className="pick">
                <legend>誰に</legend>
                {members.map((m) => (
                  <label key={m.id} className="pchip">
                    <input type="checkbox" name="to" value={m.id} defaultChecked={!m.isMe && m.canNotify} disabled={!m.canNotify} />
                    <span>
                      {m.name}
                      {m.isMe && '(自分)'}
                    </span>
                  </label>
                ))}
              </fieldset>
              {members.some((m) => !m.canNotify) && <p className="hint">灰色の人は、まだ通知を受け取る設定をしていません。</p>}
              {me && !me.canNotify && (
                <p className="hint">
                  <button className="textbtn green" type="button" onClick={() => void enablePush()}>
                    この iPhone で通知を受け取る
                  </button>
                  {pushNote}
                </p>
              )}
              <fieldset className="pick">
                <legend>いつ</legend>
                <label className="pchip">
                  <input type="radio" name="when" checked={when === 'now'} onChange={() => setWhen('now')} />
                  <span>今すぐ</span>
                </label>
                <label className="pchip">
                  <input type="radio" name="when" checked={when === 'at'} onChange={() => setWhen('at')} />
                  <span>日時を決める</span>
                </label>
              </fieldset>
              {when === 'at' && (
                <label className="tfield">
                  <span>通知する日時</span>
                  <input type="datetime-local" value={at} onChange={(e) => setAt(e.currentTarget.value)} />
                </label>
              )}
            </>
          )}
        </>
      )}
      {error && (
        <p className="ferr" role="alert">
          {error}
        </p>
      )}
      <div className="srow">
        <button className="cancel" type="button" onClick={props.onClose}>
          やめる
        </button>
        <button className="main-btn" type="submit">
          {editing ? '保存' : '足す'}
        </button>
      </div>
      {editing && (
        <button
          className="del-btn"
          type="button"
          onClick={() => {
            props.onRemove(editing.id)
            props.onClose()
          }}
        >
          この ToDo を消す
        </button>
      )}
    </form>
  )
}

// ---- 予算・へそくり・在庫 ----

/** 予算(表 H): 品目ごとに 点・名前・使った額 / 予算・淡いバー・%・残り。予算の無い品目は「ほか」の 1 行。最後に固定費 */
function BudgetCard({ rows, month }: { rows: HomeRows; month: string }) {
  return (
    <section className="card" aria-labelledby="bud-h">
      <div className="chead">
        <h2 id="bud-h">予算</h2>
        <span className="sub">{Number(month.slice(5, 7))}月</span>
      </div>
      <ul className="dashlist">
        {rows.budgetRows.map((c) => {
          const over = c.amount > c.budget
          const ratio = c.budget > 0 ? Math.round((c.amount / c.budget) * 100) : null
          return (
            <li key={c.itemCategoryId} className={`brow${over ? ' over' : ''}`} style={{ '--c': `var(${c.color})` } as React.CSSProperties}>
              <span className="ctop">
                <span className="dot" style={{ background: 'var(--c)' }} />
                <span className="name">{c.name}</span>
                <span className="amt">{yen(c.amount)}</span>
                <span className="of">/ {yen(c.budget)}</span>
              </span>
              <span className="hbar" aria-hidden="true">
                <i style={{ inlineSize: `${Math.min(ratio ?? (c.amount > 0 ? 100 : 0), 100)}%` }} />
              </span>
              <span className="under num">
                <span>{ratio === null ? '' : `${ratio}%`}</span>
                <span>{over ? `超過 ${yen(c.amount - c.budget)}` : `残り ${yen(c.budget - c.amount)}`}</span>
              </span>
            </li>
          )
        })}
        {rows.other && (
          <li className="brow">
            <span className="ctop">
              <span className="dot" style={{ background: 'var(--c7)' }} />
              <span className="name">ほか</span>
              <span className="amt">{yen(rows.other.amount)}</span>
            </span>
            <span className="under">
              <span>{rows.other.items.map((i) => `${i.name} ${yen(i.amount)}`).join(' · ')}</span>
            </span>
          </li>
        )}
      </ul>
      {rows.fixed && (
        <Link className="fixed-row dashtop" to={`/list?month=${month}&filter=fixed`}>
          <span>固定費</span>
          <span className="num">{yen(rows.fixed.amount)} ›</span>
        </Link>
      )}
    </section>
  )
}

function StockCard({ data }: { data: HomeResponse }) {
  return (
    <nav className="card" style={{ paddingBlock: 2 }} aria-label="在庫アラート・要確認">
      <ul className="dashlist" style={{ margin: 0 }}>
        <li>
          <Link className="link-row" to="/stock">
            <span>在庫アラート</span>
            <b>
              {data.stockSoon.length}
              <span className="visually-hidden"> 件</span> ›
            </b>
          </Link>
          {data.stockSoon.slice(0, 5).map((s) => (
            <Link key={s.id} className="stock-row" to="/stock">
              <span>{s.name}</span>
              <span className="soon num">{s.forecast === null ? '買い置きなし' : s.forecast.daysLeft < 0 ? 'なくなる日を過ぎた' : `あと${s.forecast.daysLeft}日`}</span>
            </Link>
          ))}
          {data.stockSoon.length > 5 && (
            <Link className="stock-row" to="/stock">
              <span className="faint">ほか {data.stockSoon.length - 5} 件</span>
            </Link>
          )}
        </li>
        <li>
          <Link className="link-row" to="/review">
            <span>要確認</span>
            <b>
              {data.reviewCount}
              <span className="visually-hidden"> 件</span> ›
            </b>
          </Link>
        </li>
      </ul>
    </nav>
  )
}

/** へそくりの計算式(AB1・AB2〜AB4 の両方。各行の式は内訳の行の i ボタン) */
function HesokuriTip() {
  return (
    <InfoTip label="へそくりの計算式">
      <p>へそくり = 口座残高 − もしもの時のお金 − 結婚資金 − 固定費 − 今月の支出 + 振込予定 − 取り置き − 残り予算</p>
    </InfoTip>
  )
}

/** 口座の内訳(表 AB)。へそくりを大きく出し、内訳はその場で開く。残高の更新が無ければ(AB1)入れる所だけ */
function AccountPanel({ account }: { account: Account | null }) {
  const [entering, setEntering] = useState(false)
  const enter = (
    <button className="textbtn green" type="button" onClick={() => setEntering(true)}>
      残高を入れる
    </button>
  )
  const alerts = account && accountAlerts(account)
  return (
    <>
      <section className="card pad" aria-labelledby="hes-h">
        <div className="chead">
          <span className="infoline">
            <h2 id="hes-h">へそくり</h2>
            <HesokuriTip />
          </span>
          {account && <span className="sub num">{shortDate(account.balance.recordedOn)}の残高から</span>}
        </div>
        <div className="hes">
          {account && alerts ? <b className={`num${alerts.hesokuriBad ? ' bad' : ''}`}>{yen(account.hesokuri)}</b> : <span />}
          {enter}
        </div>
        {alerts?.shortage != null && <p className="hwarn">結婚資金に {yen(alerts.shortage)} 足りません</p>}
        {account && (
          <details>
            <summary className="hsum dashtop">内訳</summary>
            <dl className="hacct">
              {accountRows(account).map((r) => (
                <div key={r.label}>
                  <dt className="infoline">
                    {r.label}
                    {r.formula !== null && (
                      <InfoTip label={`${r.label}の計算式`}>
                        <p>{r.formula}</p>
                      </InfoTip>
                    )}
                  </dt>
                  <dd className="num">{yen(r.amount)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </section>
      <BalanceDialog open={entering} onClose={() => setEntering(false)} />
    </>
  )
}

function balanceError(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  return '保存できませんでした。もう一度押してください。'
}

/** 家計の口座の残高を入れる小窓(表 AD)。口が断る誤りを中に出すので、応答を待って閉じる */
function BalanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useModal(open)
  const titleId = useId()
  const amountRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setError(null)
    onClose()
  }
  const save = useMutation({
    mutationFn: (b: { amount: number }) => api.request('POST /api/account/balance', {}, b),
    onSuccess: close,
    onError: (e) => setError(balanceError(e)),
    // ホームの鍵は月の問い合わせを含む(`/api/home?month=…`)ので、前の部分で当てる(在庫の画面と同じ)
    onSettled: refetchHome,
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const amount = parseYen(amountRef.current?.value ?? '')
    if (amount === null || amount < 0 || amount > BALANCE_MAX) return setError('残高を 0 から 100 億までの数で入れてください。')
    save.mutate({ amount })
  }
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      {open && (
        <form onSubmit={submit}>
          <h2 id={titleId}>今日の家計の口座の残高</h2>
          <label className="fld">
            <span>残高(円)</span>
            <input ref={amountRef} name="amount" inputMode="numeric" required autoFocus />
          </label>
          {error && (
            <p className="ferr" role="alert">
              {error}
            </p>
          )}
          <div className="sheet-actions">
            <button className="sbtn" type="button" onClick={close}>
              やめる
            </button>
            <button className="pbtn" type="submit" disabled={save.isPending}>
              {save.isPending ? '保存中…' : '記録する'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}
