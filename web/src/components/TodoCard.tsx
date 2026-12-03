// ホームの家族の ToDo のカード(要求.md「家族の ToDo」・見た目.md §6 の表 TO・TF・TG・TP)。並び・絞り込み・文言の規則は lib/todos.ts、ここは表示と保存
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { jstDate, nowIso } from '../../shared/dates'
import { TODO_CATEGORIES, TODO_CATEGORY_LABELS, TODO_TITLE_MAX, todoNotifyAt, type TodoCategory } from '../../shared/todos'
import type { Body } from '../../shared/contracts'
import { Icon, type IconName } from './Icon'
import { useModal } from './useModal'
import { useSheetDrag } from './useSheetDrag'
import { isBackdropPoint } from '../lib/sheet'
import { homeQueries, refetchHome, type HomeResponse } from '../lib/home'
import { dayLabel, emptyText, filterAfterSave, isOverdue, notifyAtOf, notifyText, TODO_FIRST_FILTER, todoPages, todoView, type Member, type Todo } from '../lib/todos'
import { turnOnPush } from '../lib/push'
import { api } from '../lib/query'
import { ApiError, BAR_ERROR_TEXT, pathOf, shownInBar } from '../lib/api'

/** カテゴリのアイコン(見た目.md §5) */
const CATEGORY_ICONS: Record<TodoCategory, IconName> = { shop: 'bag', paper: 'papers', chore: 'house', out: 'pin', other: 'dots' }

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

export function TodoCard({ todos, members, month }: { todos: Todo[]; members: Member[]; month: string }) {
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
  const drag = useSheetDrag(state !== null, props.onClose)
  // 開いたときはシートそのものに合わせる(入力欄に合わせると、開いた途端にキーボードが出て選ぶ所が隠れる)。
  // <dialog> に autofocus があると showModal は中の入力欄でなく dialog に合わせる(HTML の dialog の focusing steps)。開く前に付けておく
  useLayoutEffect(() => {
    ref.current?.setAttribute('autofocus', '')
  }, [ref])
  return (
    <dialog ref={ref} className="tsheet" style={drag.style} aria-labelledby={titleId} onClose={props.onClose} onClick={(e) => !drag.clickAfterDrag() && e.target === e.currentTarget && isBackdropPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()) && props.onClose()}>
      {state && <TodoForm key={state.editing?.id ?? 'new'} {...props} editing={state.editing} titleId={titleId} drag={drag.handle} />}
    </dialog>
  )
}

function TodoForm(props: TodoFormProps & { editing: Todo | null; titleId: string; drag: ReturnType<typeof useSheetDrag>['handle'] }) {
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
      {/* つまみと題(つかむ所)を下へ引くと閉じる */}
      <div className="sheet-head" {...props.drag}>
        <div className="grab" />
        <h2 id={props.titleId}>{editing ? 'ToDo を直す' : 'ToDo を足す'}</h2>
      </div>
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
