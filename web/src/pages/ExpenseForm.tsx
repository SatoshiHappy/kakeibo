// 確かめて保存(見本はモック 14 版の confirm)。下書きから・手入力・保存済みの支出を直す。正本: データと照合 §4.7・表 V・表 T・§5
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { del, get, set } from 'idb-keyval'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
  rereadStep,
  type RereadPost,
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
  // 読み直しの間(データと照合の表 RV): 番号・押した時の回・行・応答(描く元)・初めの値・口の応答・断りの文・どの応答より後に取れたものを見るか
  // (seenAt = 断られた・届かなかった時の cache の dataUpdatedAt。押した時は null = 押す前の応答も見てよい。時刻として前後を比べず、変わったかだけを見る)。
  // 入力は読み取りが終わってから消す(2026-11-30 ユーザー回答「aiの読み取りが完了してから消せば？」)。終わったかは口の応答が届いたかでなく、取れた応答の回と表示で決める
  type Rereading = { id: number; round: number; row: 'V1' | 'V3'; data: FormResponse; initial: ExpenseDraft; post: RereadPost; error: string | null; seenAt: number | null }
  const [rr, setRr] = useState<Rereading | null>(null)
  // 読み直しを終えた後も残す断りの文(表 RV の RV7・RV8)
  const [rereadError, setRereadError] = useState<string | null>(null)
  const seq = useRef(0)
  // 続けて押しても 1 回だけ頼む(rr が描画に出る前の 2 回目の押しを止める)。押した時の作り直しの回数と番号を持ち、作り直した後(RV5)は
  // 前の要求が終わる前でも押せる(前の要求の応答は、下の onSuccess・onError が番号で見分けて rr と cache に触れない)
  const pressing = useRef<{ generation: number; id: number } | null>(null)
  // 今の読み直しの番号(口の応答が今の読み直しのものかを見分ける)。描いた直後(layout effect = ほかの処理が割り込む前)に rr から写し、
  // 押した時にも入れる。前の要求の callback は押す前の描画の値を持ち続けるので、rr の値を直に読まない
  const currentReread = useRef<number | null>(null)
  const queryClient = useQueryClient()
  const q = useApiQuery('GET /api/expense-form', formParams(mode), {
    refetchInterval: (query) => (rr !== null || (query.state.data?.receipt?.read === 'reading' && !manual) ? POLL_MS : false),
  })
  const stored = useStoredDraft(storeKey(mode))
  // 初めの値は、画面を開いた後に取った応答だけで作る(端末に残った古い応答から作ると、保存で前の直しを巻き戻す)。
  // 端末の応答を戻し終えてから画面を描く(main.tsx の AfterRestore)。開いた後に取れたかは、応答の dataUpdatedAt が開いた時から
  // 変わったかで見る(isFetchedAfterMount は落ちた回でも true。時刻として前後を比べない。読み込みが通るたびに変わり、描き直しも起きる。同じミリ秒の 2 回の書き込みは見分けられず、次に取れるまで待つ。
  // この画面の setQueryData でも変わる: 読み直しの done と、支出を直す画面の明細データを外す。どちらも口の応答・押した後の入力の止め方で、取れた応答と同じに扱ってよい)。
  // 開いた後に取れた応答があれば、その後の読み込みが落ちても誤りの画面にしない(入力を消さない)
  const [openedSeen] = useState(q.dataUpdatedAt)
  const fresh = q.dataUpdatedAt !== openedSeen
  const start = q.data !== undefined && fresh ? startOf(mode, q.data, undefined, manual) : null
  const notFound = q.isError && q.error instanceof ApiError && q.error.status === 404
  // 読めなかった・手で入力する(V3)で入力を始めた後に読み取りが終わっても、入力を置き換えない。入れ替えるかは人が選ぶ
  const [held, setHeld] = useState(false)
  const [replaced, setReplaced] = useState(false)
  // 行が変わった描画のうちに直す(React の「前の描画の値を覚える」形。effect で直すと 1 回古い形で描く)。読み直しの間は押した時の行のまま
  const [seenRow, setSeenRow] = useState<string | undefined>(undefined)
  if (rr === null && start?.row !== seenRow) {
    setSeenRow(start?.row)
    // 行が変わったら、前の行での読み直しの断りの文は出さない
    setRereadError(null)
    if (start?.row === 'V3') setHeld(true)
    // 読み取り中(V2)は入力を出していないので、守る入力も無い
    if (start?.row === 'V2') setHeld(false)
  }

  // 読み直した結果で入力を作り直す(表 RV の RV3・RV5): 端末に残した入力を使わず(消すのは下の effect)、
  // 入力の守り(held)と「待たずに手で入力する」は読み直した後の行から決め直す(読めなかった = V3 ならまた守る)
  const [generation, setGeneration] = useState(0)
  const rebuild = () => {
    setRr(null)
    setReplaced(true)
    setManual(false)
    setHeld(false)
    setSeenRow(undefined)
    setGeneration((g) => g + 1)
  }
  const draftKey = storeKey(mode)
  useEffect(() => {
    if (generation > 0) void del(draftKey).catch((e: unknown) => console.warn('draft delete failed', e))
  }, [generation, draftKey])
  // 押した後(断られた・届かなかったなら、その後)に取れた最新の応答で次を決める(表 RV)。描く時に直す(上の seenRow と同じ形)
  const step =
    rr && rereadStep(rr.round, rr.post, notFound ? 'not_found' : rr.seenAt === null || q.dataUpdatedAt !== rr.seenAt ? (q.data?.receipt ?? null) : null)
  if (step === 'rebuild') rebuild()
  else if (step === 'keep' || step === 'leave') {
    setRereadError(step === 'keep' ? (rr?.error ?? null) : null)
    setRr(null)
  }
  // 口の応答で rr を変えるのは番号が今の読み直しと同じときだけ(取れた応答で先に作り直した・終えた後に遅れて届いた応答では変えない)
  const update = (id: number, patch: Partial<Rereading>) => setRr((r) => (r && r.id === id ? { ...r, ...patch } : r))
  const rrId = rr?.id ?? null
  useLayoutEffect(() => {
    currentReread.current = rrId
  }, [rrId])
  const reread = useMutation({
    mutationFn: (v: { receiptId: number; id: number }) => api.request('POST /api/receipts/:id/read', { id: v.receiptId }, { reread: true }),
    // 通った(RV3): 応答を cache に入れ(5 秒ごとの読み込みの古い応答に上書きさせない)、表で作り直す。
    // 遅れて届いた応答(取れた応答で先に作り直した・終えた後)は cache にも触れない(書くと dataUpdatedAt が変わり、次の読み直しが
    // 失敗の後に取れた応答と見誤る)。読み込み直しは onSettled がする
    onSuccess: async (receipt, v) => {
      if (currentReread.current !== v.id) return
      await queryClient.cancelQueries({ queryKey: [formKey(mode)] })
      // 待つ間に取れた応答で作り直した・次の読み直しを押したなら、もう今の読み直しではない
      if (currentReread.current !== v.id) return
      // 手元に回の進んだ応答があれば(ほかの端末の次の読み直し)、古い応答で戻さない(undefined = 書かない)
      queryClient.setQueryData<FormResponse>([formKey(mode)], (d) => (d && !(d.receipt && d.receipt.attempt > receipt.attempt) ? { ...d, receipt } : undefined))
      update(v.id, { post: 'done' })
    },
    // 断られた・届かなかった: その後に取れた応答で決める(RV4〜RV9。失敗の前に取れた応答では決めない)。
    // 届かなかったときは、口で読み直しが進んだかを読み込めるまで決めない(RV9)
    onError: (e, v) => {
      const offline = isOffline(e)
      const error = offline && !shownInBar(e) ? '通信できませんでした。つながったら、読み直しの結果を確かめます。' : errorText(e)
      update(v.id, { post: offline ? 'offline' : 'refused', error, seenAt: queryClient.getQueryState([formKey(mode)])?.dataUpdatedAt ?? 0 })
    },
    onSettled: (_data, _error, v) => {
      if (pressing.current?.id === v.id) pressing.current = null
      void refetchAfterSave({ queryKey: [formKey(mode)] })
    },
  })
  const startReread = (row: 'V1' | 'V3') => {
    const data = q.data
    const receipt = data?.receipt
    if (mode.kind !== 'receipt' || pressing.current?.generation === generation || rr !== null || !data || !receipt || !start || !('draft' in start)) return
    const id = ++seq.current
    pressing.current = { generation, id }
    currentReread.current = id
    setRereadError(null)
    setRr({ id, round: receipt.attempt, row, data, initial: start.draft, post: 'pending', error: null, seenAt: null })
    reread.mutate({ receiptId: mode.receiptId, id })
  }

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

  // 開いた後に取れた応答が無い・もう無い(404)ときだけ誤りの画面
  if (q.isError && (!fresh || notFound)) {
    return shell(<p className="note">{notFound ? '見つかりません。もう保存したか、捨てた下書きです。' : '読み込めませんでした。通信のある所で開き直してください。'}</p>)
  }
  if (!q.data || !start || stored === undefined) return shell(<p className="note">読み込み中…</p>)
  const data = q.data
  if (start.row === 'V4') return shell(<p className="note">保存済みの支出を開いています…</p>)
  if (start.row === 'V7') return shell(<StatementEditor mode={mode} data={data} />)
  // 読み直しの間は押した時の行と入力を残す(読み取り中 = V2 になっても)
  const keepV3 = rr === null && held && start.row === 'V1'
  const usable = replaced ? null : usableStored(start.row, stored, data.expense, data.paidFrom)
  const editing = rr !== null ? { row: rr.row, initial: rr.initial } : 'draft' in start ? { row: keepV3 ? ('V3' as const) : start.row, initial: usable ?? start.draft } : null
  if (editing === null)
    return shell(
      <>
        <Photos receiptId={must(data.receipt, 'V2 はレシートの画面').id} count={must(data.receipt, 'V2 はレシートの画面').images.length} text="読み取り中…(終わると自動で入ります)" />
        <button className="sbtn" type="button" onClick={() => setManual(true)}>
          待たずに手で入力する
        </button>
      </>,
    )
  const { row } = editing
  return (
    <Editor
      key={`${storeKey(mode)}:${row}:${generation}`}
      mode={mode}
      data={rr !== null ? rr.data : data}
      row={row}
      initial={editing.initial}
      restored={rr === null && usable !== null}
      onReread={startReread}
      rereading={rr !== null}
      notice={rr?.error ?? rereadError}
      clearNotice={() => setRereadError(null)}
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

/** 口に届かなかった(通信の誤り) */
const isOffline = (e: unknown) => !(e instanceof ApiError) || e.status === null

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  // 2 つ目の条件は型を狭めるため(1 つ目が真なら来ない)
  if (isOffline(e) || !(e instanceof ApiError)) return '通信できませんでした。通信のある所でもう一度押してください。'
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
  /** 「読み直す」(V1・V3。表 RV は画面の側が持つ) */
  onReread: (row: 'V1' | 'V3') => void
  /** 読み直しの間(表 RV。入力を止め、押した時の応答で描く) */
  rereading: boolean
  /** 読み直しの断りの文(表 RV の RV7〜RV9) */
  notice: string | null
  /** 保存・捨てる・消すを押した(読み直しの断りの文を消す) */
  clearNotice: () => void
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
    onMutate: () => {
      setErrors([])
      props.clearNotice()
    },
    onSuccess: leave,
    onError: (e) => setErrors(e instanceof FormErrors ? e.errors : [errorText(e)]),
  })
  const remove = useMutation({
    mutationFn: () => {
      if (mode.kind === 'expense') return api.request('DELETE /api/expenses/:id', { id: mode.expenseId, baseUpdatedAt: draft.baseUpdatedAt ?? '' })
      if (mode.kind === 'receipt') return api.request('DELETE /api/receipts/:id', { id: mode.receiptId })
      throw new Error('remove: 手で入力した新しい支出は、保存の前なので消すものが無い')
    },
    onMutate: () => props.clearNotice(),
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
  const busy = save.isPending || remove.isPending || props.rereading || unlink.isPending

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
          {(row === 'V1' || row === 'V3') && (props.rereading || data.receipt.read !== 'reading') && (
            // 読み取り中(「待たずに手で入力する」の V3)は出さない: 押すと今の回をもう一度読み、外の AI を 2 回呼ぶ(表 RR の RR4)
            <button className="sbtn" type="button" disabled={busy} onClick={() => (row === 'V1' || row === 'V3') && props.onReread(row)}>
              {props.rereading ? '読み直しています…' : '読み直す'}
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

      <div className="panel" inert={props.rereading}>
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

      <section className="panel" aria-labelledby="items-title" inert={props.rereading}>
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

      {(errors.length > 0 || props.notice) && (
        <ul className="ferrs" role="alert">
          {props.notice && <li key="reread">{props.notice}</li>}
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

