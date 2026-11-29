// 確かめて保存(見本はモック 14 版の confirm)。下書きから・手入力・保存済みの支出を直す。正本: データと照合 §4.7・表 V・表 T・§5
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { del, get, set } from 'idb-keyval'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { shownCategories, type PendingCategory } from '../lib/categoryEdits'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { Confirm } from '../components/Confirm'
import { useModal } from '../components/useModal'
import { Icon } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { decodePaidFrom, encodePaidFrom, optionsWithCurrent } from '../lib/paidFrom'
import { Screen, TopBar } from '../components/Shell'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import {
  adjustmentSummary,
  blankItem,
  flipSign,
  isNegativeYen,
  parseYen,
  readFailure,
  type ExpenseDetail,
  startOf,
  toBody,
  totalLine,
  totals,
  uncategorizedId,
  usableStored,
  type AdjustmentDraft,
  loadStoredDraft,
  type ExpenseDraft,
  type FormResponse,
  type ItemDraft,
  type Mode,
  type Rate,
} from '../lib/expenseForm'
import { shortDate, yen } from '../lib/format'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import { must } from '../../shared/must'

const POLL_MS = 5000
const MAX_ITEMS = 200
const MAX_ADJUSTMENTS = 20

export function ReceiptForm() {
  const { id } = useParams()
  return <ExpenseFormPage key={`r${id}`} mode={{ kind: 'receipt', receiptId: Number(id) }} />
}
export function NewExpenseForm() {
  return <ExpenseFormPage key="new" mode={{ kind: 'new' }} />
}
export function EditExpenseForm() {
  const { id } = useParams()
  return <ExpenseFormPage key={`e${id}`} mode={{ kind: 'expense', expenseId: Number(id) }} />
}

const formParams = (m: Mode) =>
  m.kind === 'receipt'
    ? { receipt: m.receiptId, expense: undefined }
    : m.kind === 'expense'
      ? { receipt: undefined, expense: m.expenseId }
      : { receipt: undefined, expense: undefined }
/** 入力の画面の口の問い合わせの鍵(useApiQuery と同じパス) */
const formKey = (m: Mode) => pathOf('GET /api/expense-form', formParams(m))
const storeKey = (m: Mode) => `kakeibo-form:${m.kind === 'receipt' ? `receipt-${m.receiptId}` : m.kind === 'expense' ? `expense-${m.expenseId}` : 'new'}`
/** 戻る先: 確かめるから開いた直す画面(`?from=review`)は確かめるへ、ほかの直す画面は一覧へ、下書き・手入力は撮るへ */
const backOf = (m: Mode, from: string | null) =>
  m.kind === 'expense'
    ? from === 'review'
      ? ({ to: '/review', label: '要確認に戻る' } as const)
      : ({ to: '/list', label: '一覧に戻る' } as const)
    : ({ to: '/capture', label: '撮るに戻る' } as const)

/** 保存の後に古くなる一覧(撮る・ホーム・一覧・在庫・確かめる) */
const refetchLists = () =>
  refetchAfterSave({
    predicate: (q) => {
      const k = String(q.queryKey[0])
      return k === pathOf('GET /api/receipts') || k.startsWith(pathOf('GET /api/home')) || k.startsWith(pathOf('GET /api/expenses')) || k === pathOf('GET /api/stock') || k.startsWith(pathOf('GET /api/review'))
    },
  })

/** 端末に残した入力(401 の再読み込みの前に残したもの。基盤 §3.2)。読み終わるまで undefined */
function useStoredDraft(key: string) {
  const [stored, setStored] = useState<ExpenseDraft | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    loadStoredDraft(() => get<unknown>(key)).then(
      (d) => live && setStored(d),
      (e: unknown) => {
        console.error('stored_draft_unreadable', e)
        if (live) setStored(null)
      },
    )
    return () => {
      live = false
    }
  }, [key])
  return stored
}

function ExpenseFormPage({ mode }: { mode: Mode }) {
  const navigate = useNavigate()
  const [manual, setManual] = useState(false)
  const q = useApiQuery('GET /api/expense-form', formParams(mode), {
    refetchInterval: (query) => (query.state.data?.receipt?.read === 'reading' && !manual ? POLL_MS : false),
  })
  const stored = useStoredDraft(storeKey(mode))
  // 読み直す間は、押した時の応答で画面を描く(口は回を進めてから読み終えるまで読み取り中を返すので、その間の読み込み = 窓に戻った時・5 秒ごと
  // の応答で V2 に移ると、入力が消え、読み直しの結果も出ない)。入力は読み直しが終わってから作り直す(2026-11-30 ユーザー回答「aiの読み取りが完了してから消せば？」)
  const [frozen, setFrozen] = useState<FormResponse | null>(null)
  const view = frozen ?? q.data
  // 初めの値は、画面を開いた後に取った応答だけで作る(端末に残った古い応答から作ると、保存で前の直しを巻き戻す)。
  // 端末の応答を戻し終えてから画面を描く(main.tsx の AfterRestore)ので、戻した応答の時刻は開いた時より前。
  // 開いた後に取れた応答があれば、その後の読み込みが落ちても誤りの画面にしない(入力を消さない。isFetchedAfterMount は落ちた回でも true なので時刻で見る)
  const [openedAt] = useState(() => Date.now())
  const fresh = q.dataUpdatedAt >= openedAt
  const start = view !== undefined && (frozen !== null || fresh) ? startOf(mode, view, undefined, manual) : null
  // 読めなかった・手で入力する(V3)で入力を始めた後に読み取りが終わっても、入力を置き換えない。入れ替えるかは人が選ぶ
  const [held, setHeld] = useState(false)
  const [replaced, setReplaced] = useState(false)
  // 行が変わった描画のうちに直す(React の「前の描画の値を覚える」形。effect で直すと 1 回古い形で描く)
  const [seenRow, setSeenRow] = useState<string | undefined>(undefined)
  if (start?.row !== seenRow) {
    setSeenRow(start?.row)
    if (start?.row === 'V3') setHeld(true)
    // 読み取り中(V2)は入力を出していないので、守る入力も無い(開いた時に読み取り中など。「読み直す」の後は reread.done が決め直す)
    if (start?.row === 'V2') setHeld(false)
  }

  // 「読み直す」(表 V の V1・V3・表 RR の RR5・RR7)。通ったら応答のレシートで入力を作り直す(読めた → 読めたでも)。
  // 端末に残した入力を消し(開き直しても前の入力を戻さない)、5 秒ごとの読み込みの古い応答に上書きさせない。
  // 入力の守り(held)と「待たずに手で入力する」は読み直した後の行から決め直す(読めなかった = V3 ならまた守る)。
  // 待つ所(端末の削除・読み込みの取り消し)を先に済ませてから、状態をまとめて変える(途中の形を描かない)
  const queryClient = useQueryClient()
  // 読み直しが通った回数(入力の key に入れる)
  const [generation, setGeneration] = useState(0)
  // 届かなかった(通信の誤り)時刻。口では読み直しが進んでいるかもしれないので、その後に読み込めるまで「読み直す」を出さない(外の AI を 2 回呼ばない)
  const [unsureAt, setUnsureAt] = useState<number | null>(null)
  const reread = {
    start: () => setFrozen(q.data ?? null),
    // 断られた・届かなかった: 押した時の応答に戻して入力を残す(読み直す間の読み込みが取った読み取り中・誤りで描き直さない)。
    // 呼び手がこの後に読み込み直し、そこで行が変われば(ほかの端末が保存した・口で読み直しが進んでいた)、その行の画面になる
    failed: async (offline: boolean) => {
      await queryClient.cancelQueries({ queryKey: [formKey(mode)] })
      if (frozen) queryClient.setQueryData<FormResponse>([formKey(mode)], frozen)
      setFrozen(null)
      if (offline) setUnsureAt(Date.now())
    },
    done: async (receipt: NonNullable<FormResponse['receipt']>) => {
      await queryClient.cancelQueries({ queryKey: [formKey(mode)] })
      queryClient.setQueryData<FormResponse>([formKey(mode)], (d) => (d ? { ...d, receipt } : d))
      setFrozen(null)
      setUnsureAt(null)
      setReplaced(true)
      setManual(false)
      setHeld(false)
      setSeenRow(undefined)
      setGeneration((g) => g + 1)
      // 端末の入力は replaced で使わなくなったので、消すのは待たない(消せなくても画面を止めない)
      void del(storeKey(mode)).catch((e: unknown) => console.warn('draft delete failed', e))
    },
  }
  const canReread = unsureAt === null || q.dataUpdatedAt > unsureAt

  const redirect = start?.row === 'V4' ? start.to : null
  useEffect(() => {
    if (redirect) navigate(redirect, { replace: true })
  }, [redirect, navigate])

  const [search] = useSearchParams()
  const back = backOf(mode, search.get('from'))
  const title = mode.kind === 'expense' ? '支出を直す' : mode.kind === 'new' ? '手で入力' : '確かめて保存'
  const shell = (children: ReactNode, right?: ReactNode) => (
    <Screen label={title} tabs={false} top={<TopBar title={title} left={back} right={right} />}>
      {children}
    </Screen>
  )

  // 読み直す間は押した時の応答で描き続ける。ほかは、開いた後に取れた応答が無い・もう無い(404)ときだけ誤りの画面
  const notFound = q.isError && q.error instanceof ApiError && q.error.status === 404
  if (q.isError && !frozen && (!fresh || notFound)) {
    return shell(<p className="note">{notFound ? '見つかりません。もう保存したか、捨てた下書きです。' : '読み込めませんでした。通信のある所で開き直してください。'}</p>)
  }
  if (!view || !start || stored === undefined) return shell(<p className="note">読み込み中…</p>)
  const data = view
  if (start.row === 'V4') return shell(<p className="note">保存済みの支出を開いています…</p>)
  if (start.row === 'V7') return shell(<StatementEditor mode={mode} data={data} />)
  if (start.row === 'V2')
    return shell(
      <>
        <Photos receiptId={must(data.receipt, 'V2 はレシートの画面').id} count={must(data.receipt, 'V2 はレシートの画面').images.length} text="読み取り中…(終わると自動で入ります)" />
        <button className="sbtn" type="button" onClick={() => setManual(true)}>
          待たずに手で入力する
        </button>
      </>,
    )
  const keepV3 = held && start.row === 'V1'
  const row = keepV3 ? 'V3' : start.row
  const usable = replaced ? null : usableStored(start.row, stored, data.expense, data.paidFrom)
  return (
    <Editor
      key={`${storeKey(mode)}:${row}:${generation}`}
      mode={mode}
      data={data}
      row={row}
      initial={usable ?? start.draft}
      restored={usable !== null}
      reread={reread}
      canReread={canReread}
      onUseAi={
        keepV3
          ? () => {
              setReplaced(true)
              setHeld(false)
            }
          : undefined
      }
      title={title}
      back={back}
    />
  )
}

type Back = { to: string; label: string }

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  switch (e.code) {
    case 'no_distribution_target':
      return '値引き・外税を配る商品がありません。値引きはマイナス(「−」のボタン)で入れます(返品のレシートでは逆)。外税は、その率の商品があるかを確かめてください。'
    case 'invalid_item_category':
      return '使えない商品カテゴリがあります。商品カテゴリを選び直してください。'
    case 'invalid_stock_item':
      return '使えない在庫の品物があります。選び直してください。'
    case 'invalid_payment_method':
      return '支払元を選び直してください。'
    case 'wallet_with_statement':
      return 'この支出には楽天カードの明細が紐づいているので、財布(立て替え)にできません。財布から払ったなら、下の明細の「この明細とは別の買い物」で先に外してください。'
    case 'future_date':
      return '日付が今日より後です。買った日を入れてください。'
    case 'changed':
      return 'ほかの人(ほかの端末)がこの支出を先に直しました。開き直して、もう一度直してください(今の入力は保存されていません)。'
    case 'receipt_already_saved':
    case 'saved_receipt':
      return 'このレシートはもう支出に保存されています(ほかの端末で保存したなど)。開き直してください。'
    case 'conflict':
      return 'ほかの端末で同時に読み直しています。少し待って開き直してください。'
    case 'images_not_stored':
    case 'image_missing':
      return '写真が届いていないので読み直せません。手で入力してください。'
    case 'not_found':
    case 'receipt_not_found':
      return '見つかりません。もう消された支出か下書きです。'
    default:
      return '保存できませんでした。もう一度押してください。'
  }
}

function Editor(props: {
  mode: Mode
  data: FormResponse
  row: 'V1' | 'V3' | 'V5' | 'V6'
  initial: ExpenseDraft
  restored: boolean
  /** V3 で入力中に読み取りが終わった。押すと AI の結果で入れ直す */
  onUseAi?: () => void
  /** 「読み直す」の始まり・断られた・通った(画面の側が描く応答を決める) */
  reread: { start: () => void; failed: (offline: boolean) => Promise<void>; done: (receipt: NonNullable<FormResponse['receipt']>) => Promise<void> }
  /** 「読み直す」を出してよい(届かなかった後に読み込めるまで出さない) */
  canReread: boolean
  title: string
  back: Back
}) {
  const { mode, data, row, title, back } = props
  const navigate = useNavigate()
  const [draft, setDraft] = useState(props.initial)
  const [open, setOpen] = useState<string | null>(row === 'V3' || row === 'V5' ? (props.initial.items[0]?.key ?? null) : null)
  const [adjOpen, setAdjOpen] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [confirm, setConfirm] = useState<'discard' | 'delete' | null>(null)
  const key = storeKey(mode)

  // 401 で再読み込みする前に、今の入力を端末に残す(基盤 §3.2・表 K の K2)
  const latest = useRef(draft)
  useEffect(() => {
    latest.current = draft
  }, [draft])
  useEffect(() => {
    const off = api.registerDraftSaver(() => set(key, latest.current))
    return () => void off()
  }, [key])

  const leave = async () => {
    // 保存は済んでいる。端末の下書きを消せなくても保存の誤りとしては出さない(押し直しても直らないため)。記録だけ残す
    await del(key).catch((e: unknown) => console.warn('draft delete failed', e))
    void refetchLists()
    navigate(back.to, { replace: true })
  }

  const save = useMutation({
    mutationFn: async () => {
      const b = toBody(draft)
      if (!b.ok) throw new FormErrors(b.errors)
      // 直し始めた時の版を送る(ほかの人が後から直していたら口が 409 changed で断る)。読み直した応答の版でなく、入力を始めた版(下書きが持つ)(直す画面の下書きは版を必ず持つ。無ければ空で送り、口が 400 で断る)
      if (mode.kind === 'expense') return api.request('PUT /api/expenses/:id', { id: mode.expenseId }, { ...b.body, baseUpdatedAt: draft.baseUpdatedAt ?? '' })
      const receiptId = mode.kind === 'receipt' ? mode.receiptId : null
      const r = await api.request('POST /api/expenses', {}, { ...b.body, clientRequestId: draft.clientRequestId, receiptId })
      // 前に押した保存が届いていた(応答だけ落ちた)。その後に直した入力を捨てないよう、今の入力で直す
      if ('reused' in r) {
        try {
          await api.request('PUT /api/expenses/:id', { id: r.id }, { ...b.body, baseUpdatedAt: r.updatedAt })
        } catch (e) {
          // 前の保存は届いていて、その後にほかの人が直した。入れ直すと支出が 2 つになるので、一覧から開くよう知らせる
          if (e instanceof ApiError && e.code === 'changed') throw new FormErrors(['この支出は前に押した保存で保存済みで、その後ほかの人が直しました。今の入力は保存していません。一覧から開いて直してください。'])
          throw e
        }
      }
      return r
    },
    onMutate: () => setErrors([]),
    onSuccess: leave,
    onError: (e) => setErrors(e instanceof FormErrors ? e.errors : [errorText(e)]),
  })
  const remove = useMutation({
    mutationFn: () => {
      if (mode.kind === 'expense') return api.request('DELETE /api/expenses/:id', { id: mode.expenseId, baseUpdatedAt: draft.baseUpdatedAt ?? '' })
      if (mode.kind === 'receipt') return api.request('DELETE /api/receipts/:id', { id: mode.receiptId })
      throw new Error('remove: 手で入力した新しい支出は、保存の前なので消すものが無い')
    },
    onSuccess: leave,
    onError: (e) => {
      setConfirm(null)
      // 消す口の 409 changed は、開いた後にほかの人が直した(表 VR の VR3・VR4)。直す保存の文言でなく、消していないことを知らせる
      setErrors([e instanceof ApiError && e.code === 'changed' ? 'この支出は開いた後にほかの人が直したので、消していません。開き直して、今の内容を確かめてから消してください。' : errorText(e)])
    },
  })
  // 紐づけた明細を外す(J5)。保存と同時に走らないよう busy に入れる(口が紐づけの数を読んでから書くまでの間に外れないように)。
  // 押した時点で段から行を消し、失敗したら戻して知らせる(基盤 §2.3)。支出の版は進まないので、直している入力はそのまま保存できる
  const qc = useQueryClient()
  const unlink = useMutation({
    mutationFn: (statementRowId: number) => api.request('POST /api/review/reject', {}, { statementRowId, expenseId: must(data.expense, '紐づけを外すのは支出の画面').id }),
    onMutate: async (statementRowId) => {
      setErrors([])
      await qc.cancelQueries({ queryKey: [formKey(mode)] })
      const before = qc.getQueryData<FormResponse>([formKey(mode)])
      if (before?.expense) qc.setQueryData<FormResponse>([formKey(mode)], { ...before, expense: { ...before.expense, statementRows: before.expense.statementRows.filter((c) => c.id !== statementRowId) } })
      return { before }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([formKey(mode)], ctx.before)
      setErrors([errorText(e)])
    },
    onSettled: () => {
      void refetchAfterSave({ queryKey: [formKey(mode)] })
      void refetchLists()
    },
  })

  // 「読み直す」: 口は読み終えてから応答する。読み直す間は入力を止め(inert)、通ったら画面の側が応答で入力を作り直す。
  // 断られた・届かなかったら入力はそのまま(何も捨てない)で知らせる。続けて押しても 1 回だけ頼む(isPending が描画に出る前の 2 回目を止める)
  const rereading = useRef(false)
  const reread = useMutation({
    mutationFn: (receiptId: number) => api.request('POST /api/receipts/:id/read', { id: receiptId }, { reread: true }),
    onMutate: () => setErrors([]),
    onSuccess: async (receipt) => {
      await props.reread.done(receipt)
      void refetchAfterSave({ queryKey: [formKey(mode)] })
    },
    onError: async (e) => {
      setErrors([errorText(e)])
      await props.reread.failed(!(e instanceof ApiError) || e.status === null)
      // 落ちても誤りの画面にしない(開いた後に取れた応答がある)。届かなかったときも、口で読み直しが進んだかを知るために読み込む
      void refetchAfterSave({ queryKey: [formKey(mode)] })
    },
    onSettled: () => {
      rereading.current = false
    },
  })
  const startReread = () => {
    if (mode.kind !== 'receipt' || rereading.current) return
    rereading.current = true
    props.reread.start()
    reread.mutate(mode.receiptId)
  }

  const setItem = (k: string, patch: Partial<ItemDraft>) => setDraft((d) => ({ ...d, items: d.items.map((i) => (i.key === k ? { ...i, ...patch } : i)) }))
  const setAdj = (k: string, patch: Partial<AdjustmentDraft>) =>
    setDraft((d) => ({ ...d, adjustments: d.adjustments.map((a) => (a.key === k ? { ...a, ...patch } : a)) }))
  const addItem = () => {
    const item = blankItem(uncategorizedId(data.itemCategories))
    setDraft((d) => ({ ...d, items: [...d.items, item] }))
    setOpen(item.key)
  }

  const t = totals(draft)
  const printed = data.receipt?.read === 'read' ? (data.receipt.result?.printedTotal ?? null) : null
  const line = totalLine(t.total, printed)
  const catName = new Map(data.itemCategories.map((c) => [c.id, c.name]))
  const stockName = new Map(data.stockItems.map((s) => [s.id, s.name]))
  const busy = save.isPending || remove.isPending || reread.isPending || unlink.isPending

  const right =
    mode.kind === 'receipt' ? (
      <button className="textbtn danger" type="button" disabled={busy} onClick={() => setConfirm('discard')}>
        捨てる
      </button>
    ) : undefined

  return (
    <Screen label={title} tabs={false} top={<TopBar title={title} left={back} right={right} />}>
      {data.receipt && (
        <Photos
          receiptId={data.receipt.id}
          count={data.receipt.images.length}
          text={
            row === 'V1'
              ? 'AI が読んだ内容です。'
              : row === 'V3'
                ? data.receipt.read === 'failed' || data.receipt.read === 'timed_out'
                  ? readFailure(data.receipt.read, data.receipt.errorKind).text
                  : '読めませんでした。'
                : undefined
          }
        >
          {(row === 'V1' || row === 'V3') && data.receipt.read !== 'reading' && props.canReread && (
            // 読み取り中(「待たずに手で入力する」の V3)は出さない: 押すと今の回をもう一度読み、外の AI を 2 回呼ぶ(表 RR の RR4)
            <button className="sbtn" type="button" disabled={busy} onClick={startReread}>
              {reread.isPending ? '読み直しています…' : '読み直す'}
            </button>
          )}
        </Photos>
      )}
      {props.restored && <p className="note">前に入れていた内容を戻しました。</p>}
      {props.onUseAi && (
        <p className="note" role="status">
          AI の読み取りが終わりました。入力はそのままです。{' '}
          <button className="textbtn" type="button" disabled={busy} onClick={props.onUseAi}>
            AI の結果に入れ替える
          </button>
        </p>
      )}

      <div className="panel" inert={reread.isPending}>
        <label className="frow">
          <span>店</span>
          <input value={draft.storeName} maxLength={200} onChange={(e) => setDraft({ ...draft, storeName: e.currentTarget.value })} />
        </label>
        <div className="frow2">
          <label className="frow">
            <span>日付</span>
            <input type="date" required value={draft.occurredOn} onChange={(e) => setDraft({ ...draft, occurredOn: e.currentTarget.value })} />
          </label>
          <label className="frow">
            <span>支払元</span>
            <select required value={draft.paymentMethod === '' ? '' : encodePaidFrom(draft)} onChange={(e) => setDraft({ ...draft, ...decodePaidFrom(e.currentTarget.value) })}>
              {draft.paymentMethod === '' && <option value="">選ぶ</option>}
              {(mode.kind === 'expense' ? optionsWithCurrent(data.paidFrom, draft, data.paymentMethods, data.wallets) : data.paidFrom).map((p) => (
                <option key={encodePaidFrom(p)} value={encodePaidFrom(p)}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <section className="panel" aria-labelledby="items-title" inert={reread.isPending}>
        <h2 id="items-title">
          <span>商品({draft.items.length})</span>
          <button className="textbtn" type="button" disabled={draft.items.length >= MAX_ITEMS} onClick={addItem} aria-label="商品を足す">
            + 足す
          </button>
        </h2>
        {draft.items.map((it, n) =>
          open === it.key ? (
            <ItemEditor
              key={it.key}
              no={n + 1}
              item={it}
              data={data}
              onChange={(p) => setItem(it.key, p)}
              onRemove={() => {
                setDraft((d) => ({ ...d, items: d.items.filter((x) => x.key !== it.key) }))
                setOpen(null)
              }}
              onClose={() => setOpen(null)}
            />
          ) : (
            <button key={it.key} className="irow" type="button" onClick={() => setOpen(it.key)}>
              <span className="iname">{it.name || `商品 ${n + 1}`}</span>
              <span className="chip">{it.itemCategoryId === null ? '商品カテゴリなし' : (catName.get(it.itemCategoryId) ?? '?')}</span>
              <span className="irate">
                {it.taxRate === null ? '税率不明' : `${it.taxRate}%`}
                {it.stockItemId !== null && ` · 在庫 ${stockName.get(it.stockItemId) ?? ''} +${it.stockQuantity || '?'}`}
              </span>
              <b className="num">{yenOrDash(parseYen(it.baseAmount))}</b>
            </button>
          ),
        )}
        <div className="adj">
          <span>
            商品 {yen(t.itemsTotal)}
            {draft.adjustments.length > 0 && ` + ${adjustmentSummary(draft.adjustments)}`}
          </span>
          <span className="num">{draft.adjustments.length > 0 ? `${t.adjustmentsTotal >= 0 ? '+' : ''}${yen(t.adjustmentsTotal)}` : ''}</span>
        </div>
        {adjOpen ? (
          <Adjustments
            items={draft.adjustments}
            onChange={setAdj}
            onAdd={() =>
              setDraft((d) => ({ ...d, adjustments: [...d.adjustments, { key: crypto.randomUUID(), kind: 'tax', taxRate: null, amount: '' }] }))
            }
            canAdd={draft.adjustments.length < MAX_ADJUSTMENTS}
            onRemove={(k) => setDraft((d) => ({ ...d, adjustments: d.adjustments.filter((a) => a.key !== k) }))}
            onClose={() => setAdjOpen(false)}
          />
        ) : (
          <button className="textbtn adjbtn" type="button" onClick={() => setAdjOpen(true)}>
            レシート全体の値引き・外税を直す
          </button>
        )}
      </section>

      {errors.length > 0 && (
        <ul className="ferrs" role="alert">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {mode.kind === 'expense' && data.expense && data.expense.statementRows.length > 0 && (
        <LinkedStatementRows statementRows={data.expense.statementRows} busy={busy} pending={unlink.isPending} onUnlink={(statementRowId) => unlink.mutate(statementRowId)} />
      )}
      {mode.kind === 'expense' && (
        <button className="sbtn dangerbtn" type="button" disabled={busy} onClick={() => setConfirm('delete')}>
          この支出を消す
        </button>
      )}

      <div className="savebar">
        <div className="lines">
          {line.text && <span className={`sub ${line.ok ? 'good' : 'bad'}`}>{line.text}</span>}
          <span className="big num">{yen(t.total)}</span>
        </div>
        <button className="pbtn" type="button" disabled={busy} onClick={() => save.mutate()}>
          {save.isPending ? '保存中…' : '保存'}
        </button>
      </div>

      <Confirm
        danger
        open={confirm !== null}
        title={confirm === 'delete' ? 'この支出を消しますか?' : 'この下書きを捨てますか?'}
        body={
          confirm === 'delete'
            ? data.receipt
              ? 'レシートの写真は下書きに戻ります。'
              : '消した支出は戻せません。'
            : '写真も消え、戻せません。'
        }
        action={confirm === 'delete' ? '消す' : '捨てる'}
        busy={remove.isPending}
        onAction={() => remove.mutate()}
        onClose={() => setConfirm(null)}
      />
    </Screen>
  )
}

/** 表 V の V7: 明細データから作った支出(未登録の支出と手数料の支出)は商品カテゴリだけ。選んだ時点で画面を変えて保存し、失敗したら戻して知らせる(基盤 §2.3) */
function StatementEditor({ mode, data }: { mode: Mode; data: FormResponse }) {
  const e = must(data.expense, 'V7 は支出の画面')
  // 出すのは口の値に送っている途中の値を重ねたもの(選んだ時点で出す = 基盤 §2.3)。送り終えたら読み直してから途中の値を外す
  const [pending, setPending] = useState<(PendingCategory & { gen: number })[]>([])
  const cats = shownCategories(
    e.items.map((i) => i.itemCategoryId),
    pending,
  )
  const [error, setError] = useState<string | null>(null)
  const qc = useQueryClient()
  // 送るのは 1 つずつ。送る版は、直せたら口が返す進めた後の版(続けて直す 2 つ目を自分の直しで断らせない = 表 VR の VR12)。
  // それ以外(まだ直していない・最後の直しの読み直しが済んだ・断られた後)は、読み直した口の今の版(端末の控えの値)
  const version = useRef<string | null>(null)
  const sending = useRef<Promise<unknown>>(Promise.resolve())
  // 断られたら上げる。上げる前に選んで待っていた直しは送らずに一緒に取りやめる(ほかの人の直しを見ないまま上書きしない)。
  // 断られた後の読み直しも送る順番の中で済ませるので、その間に選んだ直しは読み直した版で送る
  const generation = useRef(0)
  const seq = useRef(0)
  const change = async (index: number, itemCategoryId: number) => {
    const gen = generation.current
    const mine = { seq: ++seq.current, gen, index, itemCategoryId }
    setPending((p) => [...p, mine])
    setError(null)
    const send = sending.current.then(async () => {
      if (generation.current !== gen) return 'cancelled' as const
      try {
        const base = version.current ?? qc.getQueryData<FormResponse>([formKey(mode)])?.expense?.updatedAt ?? e.updatedAt
        const r = await api.request('PATCH /api/expenses/:id/items/:position', { id: e.id, position: must(e.items[index], '出している商品の位置').position }, { itemCategoryId, baseUpdatedAt: base })
        version.current = r.updatedAt
        return 'saved' as const
      } catch (err) {
        generation.current += 1
        version.current = null
        await refetchAfterSave({ queryKey: [formKey(mode)] })
        setPending((p) => p.filter((x) => x.gen !== gen))
        throw err
      }
    })
    sending.current = send.catch(() => undefined)
    try {
      if ((await send) === 'cancelled') return
      await refetchAfterSave({ queryKey: [formKey(mode)] })
      setPending((p) => p.filter((x) => x.seq !== mine.seq))
      // 最後に選んだ直しの読み直しが済んだら、次は口の今の版で送る(その間にほかの人が直していれば、読み直した版がそれを含む)
      if (seq.current === mine.seq) version.current = null
    } catch (err) {
      setError(errorText(err))
    } finally {
      void refetchLists()
    }
  }
  return (
    <>
      <p className="note">楽天カードの明細データから作った支出です。</p>
      <div className="panel">
        <div className="frow">
          <span>店</span>
          <span className="fval">{e.storeName}</span>
        </div>
        <div className="frow2">
          <div className="frow">
            <span>日付</span>
            <span className="fval num">{e.occurredOn.replaceAll('-', '/')}</span>
          </div>
          <div className="frow">
            <span>額</span>
            <span className="fval num">{yen(e.amount)}</span>
          </div>
        </div>
      </div>
      {error && (
        <p className="ferrs" role="alert">
          {error}
        </p>
      )}
      <section className="panel" aria-labelledby="sitems-title">
        <h2 id="sitems-title">
          <span>商品({e.items.length})</span>
        </h2>
        {e.items.map((it, i) => (
          <label key={it.position} className="frow">
            <span>
              {it.name ?? `商品 ${i + 1}`} <span className="num">{yen(it.amount)}</span>
            </span>
            <select value={cats[i]} onChange={(ev) => void change(i, Number(ev.currentTarget.value))}>
              {data.itemCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.retired ? '(やめた商品カテゴリ)' : ''}
                </option>
              ))}
            </select>
          </label>
        ))}
      </section>
    </>
  )
}

class FormErrors extends Error {
  readonly errors: string[]
  constructor(errors: string[]) {
    super('form_errors')
    this.errors = errors
  }
}

const RATES: { value: string; label: string; rate: Rate }[] = [
  { value: '', label: '不明', rate: null },
  { value: '8', label: '8%', rate: 8 },
  { value: '10', label: '10%', rate: 10 },
  { value: '0', label: '0%', rate: 0 },
]
const rateValue = (r: Rate) => (r === null ? '' : String(r))
const rateOf = (v: string) => must(RATES.find((x) => x.value === v), '選べる値は RATES の値だけ').rate
const yenOrDash = (n: number | null) => (n === null ? '—' : yen(n))

function ItemEditor(props: { no: number; item: ItemDraft; data: FormResponse; onChange: (p: Partial<ItemDraft>) => void; onRemove: () => void; onClose: () => void }) {
  const { item, data, onChange } = props
  return (
    <div className="irow open" role="group" aria-label={`商品 ${props.no}`}>
      <div className="iedit">
        <label className="fld wide">
          <span>品名</span>
          <input value={item.name} maxLength={200} onChange={(e) => onChange({ name: e.currentTarget.value })} />
        </label>
        <YenField label="額(値引のあと)" value={item.baseAmount} onChange={(v) => onChange({ baseAmount: v })} />
        <label className="fld">
          <span>商品カテゴリ</span>
          <select value={item.itemCategoryId ?? ''} onChange={(e) => onChange({ itemCategoryId: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
            <option value="">選ぶ</option>
            {data.itemCategories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.retired ? '(やめた商品カテゴリ)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="fld">
          <span>税率</span>
          <select value={rateValue(item.taxRate)} onChange={(e) => onChange({ taxRate: rateOf(e.currentTarget.value) })}>
            {RATES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <label className="fld">
          <span>在庫に足す品物</span>
          <select
            value={item.stockItemId ?? ''}
            onChange={(e) => {
              const v = e.currentTarget.value
              onChange(v === '' ? { stockItemId: null, stockQuantity: '' } : { stockItemId: Number(v), stockQuantity: item.stockQuantity || '1' })
            }}
          >
            <option value="">なし</option>
            {data.stockItems.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.retired ? '(やめた品物)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="fld">
          <span>個数</span>
          <input inputMode="numeric" disabled={item.stockItemId === null} placeholder="—" value={item.stockQuantity} onChange={(e) => onChange({ stockQuantity: e.currentTarget.value })} />
        </label>
      </div>
      <div className="iacts">
        <button className="textbtn danger" type="button" onClick={props.onRemove}>
          この商品を消す
        </button>
        <button className="sbtn" type="button" onClick={props.onClose}>
          閉じる
        </button>
      </div>
    </div>
  )
}

/** 円の額の欄。iPhone の数字のキーボードには「-」が無いので、符号はボタンで変える(返品・値引き) */
function YenField(props: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <div className="fld">
      <label htmlFor={id}>{props.label}</label>
      <div className="signed">
        <input id={id} inputMode="numeric" value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)} />
        <button className="signbtn" type="button" aria-label="マイナス" aria-pressed={isNegativeYen(props.value)} onClick={() => props.onChange(flipSign(props.value))}>
          −
        </button>
      </div>
    </div>
  )
}

function Adjustments(props: {
  items: AdjustmentDraft[]
  onChange: (k: string, p: Partial<AdjustmentDraft>) => void
  onAdd: () => void
  canAdd: boolean
  onRemove: (k: string) => void
  onClose: () => void
}) {
  return (
    <div className="adjedit" role="group" aria-label="レシート全体の値引き・外税">
      <div className="adjhead">
        <span>レシート全体の値引き・外税</span>
        <InfoTip label="値引き・外税の入れ方">
          <p>内税と、ポイントで払った分は入れません。</p>
          <p>値引きは「−」のボタンでマイナスにします(返品のレシートでは逆)。</p>
        </InfoTip>
      </div>
      {props.items.map((a, n) => (
        <div key={a.key} className="adjrow" role="group" aria-label={`値引き・外税 ${n + 1}`}>
          <label className="fld">
            <span>種類</span>
            <select value={a.kind} onChange={(e) => props.onChange(a.key, { kind: e.currentTarget.value as 'tax' | 'discount' })}>
              <option value="tax">外税</option>
              <option value="discount">値引き</option>
            </select>
          </label>
          <label className="fld">
            <span>かかる商品</span>
            <select value={rateValue(a.taxRate)} onChange={(e) => props.onChange(a.key, { taxRate: rateOf(e.currentTarget.value) })}>
              <option value="">全部</option>
              <option value="8">8% の商品</option>
              <option value="10">10% の商品</option>
              <option value="0">0% の商品</option>
            </select>
          </label>
          <YenField label="額" value={a.amount} onChange={(v) => props.onChange(a.key, { amount: v })} />
          <button className="iconbtn" type="button" aria-label={`値引き・外税 ${n + 1} を消す`} onClick={() => props.onRemove(a.key)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
      <div className="iacts">
        <button className="textbtn" type="button" disabled={!props.canAdd} onClick={props.onAdd} aria-label="値引き・外税を足す">
          + 足す
        </button>
        <button className="sbtn" type="button" onClick={props.onClose}>
          閉じる
        </button>
      </div>
    </div>
  )
}

/** レシートの写真。押すと小窓で大きく見る */
function Photos({ receiptId, count, text, children }: { receiptId: number; count: number; text?: string; children?: ReactNode }) {
  const [shown, setShown] = useState<number | null>(null)
  return (
    <div className="photos">
      {Array.from({ length: count }, (_, i) => (
        <button key={i} className="thumbbtn" type="button" aria-label={`レシートの写真 ${i + 1} 枚目を大きく見る`} onClick={() => setShown(i + 1)}>
          <img className="thumb-lg" src={pathOf('GET /api/receipts/:id/images/:position', { id: receiptId, position: i + 1 })} alt="" />
        </button>
      ))}
      {(text || children) && (
        <div className="ptext">
          {text && <p>{text}</p>}
          {children}
        </div>
      )}
      <Viewer src={shown === null ? null : pathOf('GET /api/receipts/:id/images/:position', { id: receiptId, position: shown })} label={`レシートの写真 ${shown ?? ''} 枚目`} onClose={() => setShown(null)} />
    </div>
  )
}

/** 紐づけた明細データと「別の買い物」(差の無い自動の紐づけも人が外せる = 要求「突き合わせ」。2026-11-17 ユーザー回答)。
 * 外すのは確かめるの「別の買い物」と同じ口(POST /api/review/reject)。送るのは呼ぶ側(Editor)の unlink */
function LinkedStatementRows({ statementRows, busy, pending, onUnlink }: { statementRows: ExpenseDetail['statementRows']; busy: boolean; pending: boolean; onUnlink: (statementRowId: number) => void }) {
  const [target, setTarget] = useState<number | null>(null)
  return (
    <section className="panel" aria-label="紐づけた明細データ">
      <h2>
        <span>紐づけた明細データ</span>
      </h2>
      <ul className="plain">
        {statementRows.map((c) => (
          <li key={c.id} className="lrow linked">
            <span className="mi">
              <span>
                {shortDate(c.occurredOn)} {c.description}
              </span>
            </span>
            <b className="num">{yen(c.amount)}</b>
            <button className="textbtn" type="button" disabled={busy} onClick={() => setTarget(c.id)} aria-label={`${shortDate(c.occurredOn)} ${c.description} は別の買い物`}>
              別の買い物
            </button>
          </li>
        ))}
      </ul>
      <Confirm
        open={target !== null}
        title="別の買い物にしますか?"
        body="この明細データとこの支出の紐づけを外し、また候補に出しません。明細データは「未登録」の支出になります。"
        action="別の買い物"
        busy={pending}
        onClose={() => setTarget(null)}
        onAction={() => {
          if (target !== null) onUnlink(target)
          setTarget(null)
        }}
      />
    </section>
  )
}

function Viewer({ src, label, onClose }: { src: string | null; label: string; onClose: () => void }) {
  const ref = useModal(src !== null)
  return (
    <dialog ref={ref} className="viewer" aria-label={label} onClose={onClose}>
      {src && <img src={src} alt={label} />}
      <button className="iconbtn" type="button" aria-label="閉じる" autoFocus onClick={onClose}>
        <Icon name="close" />
      </button>
    </dialog>
  )
}

