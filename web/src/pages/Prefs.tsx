// 商品カテゴリと月の予算(見本はモック 14 版の prefs)。上の月の切り替えで月を選び、その月から効く予算を直す(負担額の画面と同じ形)。正本: データと照合 §1.3・§1.4・§4.11
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { InfoTip } from '../components/InfoTip'
import { MonthSwitch, Screen, TopBar } from '../components/Shell'
import { useMonthParam } from '../components/useMonthParam'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { EFFECTIVE_AHEAD, fromMonthText } from '../lib/effectiveFrom'
import { monthLabel, yen } from '../lib/format'
import { EditWaiting } from '../components/EditWaiting'
import { fetchedOf, useEditTarget, type Fetched } from '../lib/editView'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import { KIND_CODES, KIND_RULES, kindRule } from '../../shared/kinds'
import { budgetTotal, kindOptions, moveId, parseBudget, type PrefItemCategory, type PrefsResponse } from '../lib/prefs'
import type { Body } from '../../shared/contracts'
import { must } from '../../shared/must'

/** 予算・商品カテゴリが変わると古くなる画面(ホーム・推移・総計・一覧・確かめて保存) */
const refetchAll = () =>
  refetchAfterSave({
    predicate: (q) => {
      const k = String(q.queryKey[0])
      return k.startsWith(pathOf('GET /api/prefs')) || k.startsWith(pathOf('GET /api/home')) || k.startsWith(pathOf('GET /api/summary')) || k.startsWith(pathOf('GET /api/expenses')) || k.startsWith(pathOf('GET /api/expense-form'))
    },
  })

function errorText(e: unknown) {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度入れてください。'
  if (e.code === 'duplicate_name') return '同じ名前の商品カテゴリがあります。'
  if (e.code === 'system_category') return 'この商品カテゴリはやめられません(未分類か、自動の規則が使っています)。'
  if (e.code === 'budget_not_variable') return 'この商品カテゴリは予算を持たない種類になったので、予算を入れられません。読み直してください。'
  if (e.code === 'retired_item_category') return 'この商品カテゴリはやめているので、予算を入れられません。読み直しました。'
  if (e.code === 'changed') return '商品カテゴリが開いた後に変わりました(やめた・種類を変えたなど)。読み直したので、確かめてください。'
  if (e.code === 'used_by_recurring') return '繰り返し入力がこの商品カテゴリを使っています。先に設定の「繰り返し入力」で止めるか、商品カテゴリを変えてください。'
  return '保存できませんでした。もう一度入れてください。'
}

export function Prefs() {
  const nav = useMonthParam({ ahead: EFFECTIVE_AHEAD })
  const { month } = nav
  const path = pathOf('GET /api/prefs', { month })
  const q = useApiQuery('GET /api/prefs', { month })
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'add' | 'edit' | null>(null)

  // 入力欄を離れたら保存。押した時点で計を変え、失敗したら戻して知らせる(基盤 §2.3)
  const save = useMutation({
    // 続けて直しても、口へは直した順に 1 つずつ送る(前の額が後から書かれないように)
    scope: { id: 'budget' },
    // 月を移した後に届く失敗も、保存した月の cache を戻す(path は送った時の月で持つ)
    mutationFn: ({ id, amount, fromMonth }: { id: number; amount: number | null; fromMonth: string; path: string }) =>
      api.request('PUT /api/budgets', {}, { itemCategoryId: id, fromMonth, amount }),
    onMutate: async ({ id, amount, fromMonth, path }) => {
      setError(null)
      await qc.cancelQueries({ queryKey: [path] })
      const before = qc.getQueryData<PrefsResponse>([path])
      if (before) qc.setQueryData<PrefsResponse>([path], { ...before, itemCategories: before.itemCategories.map((c) => (c.id === id ? { ...c, budget: amount, budgetFrom: fromMonth } : c)) })
      return { before, path }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([ctx.path], ctx.before)
      setError(errorText(e))
    },
    onSettled: refetchAll,
  })

  // 並びを変える。押した時点で並べ替え、失敗したら戻して知らせる(基盤 §2.3)
  const order = useMutation({
    // 続けて押しても、口へは押した順に 1 つずつ送る(古い並びが後から書かれないように)。画面はすぐ並べ替える
    scope: { id: 'category-order' },
    mutationFn: (ids: number[]) => api.request('PUT /api/item-categories/order', {}, { ids }),
    onMutate: async (ids) => {
      setError(null)
      await qc.cancelQueries({ queryKey: [path] })
      const before = qc.getQueryData<PrefsResponse>([path])
      if (before) {
        const byId = new Map(before.itemCategories.map((c) => [c.id, c]))
        qc.setQueryData<PrefsResponse>([path], { ...before, itemCategories: ids.map((id) => must(byId.get(id), '並べ替えは今の商品カテゴリの id だけ')) })
      }
      return { before }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([path], ctx.before)
      setError(e instanceof ApiError && e.code === 'order_mismatch' ? '商品カテゴリが変わっていました。読み直したので、もう一度動かしてください。' : errorText(e))
    },
    onSettled: refetchAll,
  })
  const move = (id: number, dir: -1 | 1) => {
    const ids = q.data?.itemCategories.map((c) => c.id) ?? []
    const next = moveId(ids, id, dir)
    if (next !== ids) order.mutate(next)
  }

  const unreadableText = (name: string) => `${name}: 予算は 0 以上の数で入れてください(空なら予算なし)。`
  const onBlur = (c: PrefItemCategory, value: string) => {
    const amount = parseBudget(value)
    if (amount === undefined) return setError(unreadableText(c.name))
    if (amount !== c.budget) save.mutate({ id: c.id, amount, fromMonth: month, path })
  }

  // 読めない値が入力欄に残っていれば月を移らない(MonthSwitch)
  const budgetsRef = useRef<HTMLUListElement>(null)
  const onUnreadable = (input: HTMLInputElement) => {
    const c = q.data?.itemCategories.find((x) => `bud-${x.id}` === input.id)
    if (c) setError(unreadableText(c.name))
  }

  const live = q.data?.itemCategories.filter((c) => !c.retired) ?? []
  const total = budgetTotal(live)
  return (
    <Screen
      label="予算"
      tabs={false}
      top={
        <TopBar
          title="予算"
          left={{ to: '/settings', label: '設定に戻る' }}
          right={
            <InfoTip label="予算の説明">
              <p>入力欄を離れると保存します。入れた予算はこの月から効き、次に予算を変えた月の前まで続きます。前の月はそのままです。</p>
              <p>空にすると、この月から予算なしにします。</p>
            </InfoTip>
          }
        />
      }
    >
      <MonthSwitch nav={nav} fields={budgetsRef} readable={(v) => parseBudget(v) !== undefined} onUnreadable={onUnreadable} />
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        <section className="panel" aria-label={`${monthLabel(month)}の予算`}>
          <h2>
            <span>予算の計</span>
            <span className="num">{yen(total)}</span>
          </h2>
          <ul className="plain sgrid" ref={budgetsRef}>
            {live.map((c) =>
              c.systemRole === 'uncategorized' ? (
                <li key={c.id} className="scard fixed">
                  <span className="slabel">{c.name}</span>
                  <span className="sub">予算なし</span>
                </li>
              ) : !kindRule(c.kind).monthly ? (
                // 予算は変動費の種類だけが持つ(表 M・§4.11)
                <li key={c.id} className="scard fixed">
                  <span className="slabel">
                    {c.name}
                    <span className="fxtag">{kindRule(c.kind).label}</span>
                  </span>
                  <span className="sub">予算なし</span>
                </li>
              ) : (
                <li key={c.id} className="scard">
                  <label htmlFor={`bud-${c.id}`} className="slabel">
                    {c.name}
                  </label>
                  <span className="yen">
                    <span aria-hidden="true">¥</span>
                    {/* key: 月を移したとき・保存の失敗で戻したとき・読み直したときに入力欄を今の額から作り直す */}
                    <input
                      key={`${c.id}:${month}:${c.budget}`}
                      id={`bud-${c.id}`}
                      inputMode="numeric"
                      defaultValue={c.budget === null ? '' : c.budget.toLocaleString('en-US')}
                      placeholder="なし"
                      onBlur={(e) => onBlur(c, e.currentTarget.value)}
                    />
                  </span>
                  {/* この月の予算がどの月から続いているか */}
                  <span className="sub">{fromMonthText(c.budgetFrom, month)}</span>
                </li>
              ),
            )}
          </ul>
          <div className="row2 pad">
            <button className="sbtn" type="button" onClick={() => setDialog('add')}>
              + 商品カテゴリを足す
            </button>
            <button className="sbtn" type="button" onClick={() => setDialog('edit')}>
              商品カテゴリを直す
            </button>
          </div>
        </section>
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
      <ItemCategoryDialog mode={dialog} fetched={fetchedOf(q)} itemCategories={q.data?.itemCategories ?? []} onClose={() => setDialog(null)} onMove={move} error={dialog === 'edit' ? error : null} />
    </Screen>
  )
}

/** 商品カテゴリを足す・直す小窓。口が断る誤り(名前の重なり・やめられない商品カテゴリ)を中に出すので、応答を待って閉じる */
function ItemCategoryDialog({
  mode,
  fetched,
  itemCategories,
  onClose,
  onMove,
  error: moveError,
}: {
  mode: 'add' | 'edit' | null
  /** 選んだ商品カテゴリを直す入力は、開いた後に取った応答から作る(表 E) */
  fetched: Fetched
  itemCategories: PrefItemCategory[]
  onClose: () => void
  onMove: (id: number, dir: -1 | 1) => void
  error: string | null
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const kindId = useId()
  const [error, setError] = useState<string | null>(null)
  const [moved, setMoved] = useState<{ id: number; dir: -1 | 1 } | null>(null)
  const [status, setStatus] = useState('')
  const listRef = useRef<HTMLUListElement>(null)
  // 選んだ商品カテゴリ(表 E)。選ぶ一覧は今の応答のまま出し、並べ替えは口が今の組と比べて断る(order_mismatch)
  const edit = useEditTarget(itemCategories, fetched)
  const nameRef = useRef<HTMLInputElement>(null)
  // 並べ替えで行が動いても、押したボタンにフォーカスを残す(端に着いて押せなくなったら逆向きのボタンへ)
  useEffect(() => {
    if (!moved) return
    const find = (dir: number) => listRef.current?.querySelector<HTMLButtonElement>(`button[data-move="${moved.id}:${dir}"]:not(:disabled)`)
    ;(find(moved.dir) ?? find(-moved.dir))?.focus()
  }, [moved, itemCategories])
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (mode !== null && !d.open) d.showModal()
    if (mode === null && d.open) d.close()
  }, [mode])
  const close = () => {
    setMoved(null)
    setStatus('')
    edit.close()
    setError(null)
    onClose()
  }
  const send = useMutation({
    mutationFn: (b: { id: null; body: Body<'POST /api/item-categories'> } | { id: number; body: Body<'PATCH /api/item-categories/:id'> }) =>
      b.id === null ? api.request('POST /api/item-categories', {}, b.body) : api.request('PATCH /api/item-categories/:id', { id: b.id }, b.body),
    onMutate: () => setError(null),
    onSuccess: close,
    onError: (e) => setError(errorText(e)),
    onSettled: refetchAll,
  })
  // 入力を作った時の商品カテゴリ(表 E の E6)
  const target = edit.view.kind === 'edit' ? edit.view.item : null
  // 直す入力が出た時(選んだ時か、開いた後の応答が届いた時)に名前の欄へ
  useEffect(() => {
    if (target !== null) nameRef.current?.focus()
  }, [target])

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    // 直すときは、変えた値だけを送る(選べない種類の商品カテゴリの名前だけを直しても種類を変えない = 表 M の M0。
    // ほかの人が同時に直したもう一方の値を、開いた時の値で戻さない = データと照合の表 VR の規則)
    const kind = String(f.get('kind'))
    const name = String(f.get('name')).trim()
    // 繰り越すは予算を持つ種類(表 M の monthly)のときだけ出す。ほかの種類では欄が隠れていても値は送らない(今のまま)
    const carriesOver = kindRule(kind).monthly ? f.get('carriesOver') === 'on' : undefined
    if (target === null) return send.mutate({ id: null, body: { name, kind, ...(carriesOver ? { carriesOver } : {}) } })
    const body = {
      ...(name !== target.name ? { name } : {}),
      ...(kind !== target.kind ? { kind } : {}),
      ...(carriesOver !== undefined && carriesOver !== target.carriesOver ? { carriesOver } : {}),
    }
    if (Object.keys(body).length === 0) return close()
    send.mutate({ id: target.id, body })
  }

  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      <p role="status" className="visually-hidden">
        {status}
      </p>
      {mode === 'edit' && (edit.view.kind === 'waiting' || edit.view.kind === 'failed') ? (
        // やめるは選ぶ一覧に戻る(E5 と同じ戻り先)
        <EditWaiting title="商品カテゴリを直す" titleId={titleId} failed={edit.view.kind === 'failed'} onClose={edit.close} />
      ) : mode === 'edit' && target === null ? (
        <>
          <h2 id={titleId}>直す商品カテゴリを選ぶ</h2>
          {moveError && (
            <p className="ferr" role="alert">
              {moveError}
            </p>
          )}
          <ul className="plain picklist" ref={listRef}>
            {itemCategories.map((c, i) => (
              <li key={c.id} className="pickline">
                <button className="pickrow cat" type="button" onClick={() => {
                    setStatus('') // 並べ替えの読み上げを、直す入力に持ち越さない
                    edit.open(c.id)
                  }}>
                  <span className="pname">{c.name}</span>
                  <span className="faint">
                    {kindRule(c.kind).label}
                    {c.retired ? ' · やめた' : ''}
                  </span>
                </button>
                {([-1, 1] as const).map((dir) => (
                  <button
                    key={dir}
                    className="iconbtn"
                    type="button"
                    data-move={`${c.id}:${dir}`}
                    aria-label={`${c.name}を${dir < 0 ? '上' : '下'}へ`}
                    disabled={dir < 0 ? i === 0 : i === itemCategories.length - 1}
                    onClick={() => {
                      onMove(c.id, dir)
                      setMoved({ id: c.id, dir })
                      setStatus(`${c.name}を ${i + 1 + dir} 番目にしました`)
                    }}
                  >
                    <span aria-hidden="true">{dir < 0 ? '↑' : '↓'}</span>
                  </button>
                ))}
              </li>
            ))}
          </ul>
          <div className="sheet-actions one">
            <button className="sbtn" type="button" onClick={close}>
              やめる
            </button>
          </div>
        </>
      ) : mode !== null ? (
        <form key={target?.id ?? 'new'} onSubmit={submit}>
          <h2 id={titleId}>{target ? `「${target.name}」を直す` : '商品カテゴリを足す'}</h2>
          <label className="fld">
            <span>名前</span>
            <input ref={nameRef} name="name" required maxLength={30} defaultValue={target?.name ?? ''} autoComplete="off" />
          </label>
          <div className="fld">
            <div className="fldhead">
              <label htmlFor={kindId}>種類</label>
              <InfoTip label="種類の説明">
                {KIND_CODES.map((k) => (
                  <p key={k}>
                    {KIND_RULES[k].label}: {KIND_RULES[k].help}
                  </p>
                ))}
              </InfoTip>
            </div>
            <select id={kindId} name="kind" defaultValue={target?.kind ?? KIND_CODES[0]}>
              {kindOptions(target?.kind ?? null).map((k) => (
                // data-monthly: 予算を持つ種類を選んだときだけ「繰り越す」を出す(CSS の :has)
                <option key={k.code} value={k.code} data-monthly={kindRule(k.code).monthly ? '' : undefined}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
          <div className="carryfld">
            <label className="tcont">
              <input type="checkbox" name="carriesOver" defaultChecked={target?.carriesOver ?? false} />
              予算の残りを次の月へ繰り越す
            </label>
            <InfoTip label="繰り越すの説明">
              <p>電気代のように払う月が偏るものに使います。残り(使いすぎはマイナス)を次の月へ持ち越し、へそくりでなく取り置きに数えます。</p>
            </InfoTip>
          </div>
          {error && (
            <p className="ferr" role="alert">
              {error}
            </p>
          )}
          {target && target.systemRole === null && (
            <button
              className="sbtn"
              type="button"
              disabled={send.isPending}
              onClick={() => send.mutate({ id: target.id, body: { retired: !target.retired } })}
            >
              {target.retired ? 'この商品カテゴリを戻す' : 'この商品カテゴリをやめる'}
            </button>
          )}
          <div className="sheet-actions">
            <button className="sbtn" type="button" onClick={close}>
              やめる
            </button>
            <button className="pbtn" type="submit" disabled={send.isPending}>
              {send.isPending ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  )
}
