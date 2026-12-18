// 毎月決まった支出(家賃・ネット代など)。正本: データと照合 §1.17・表 Q・§4.12
import { AddButton } from '../components/AddButton'
import { BurdenSelect } from '../components/BurdenSelect'
import { burdenChoices, burdenLabel, burdenOfKey, DEFAULT_BURDEN } from '../../shared/burdens'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { jstDate } from '../../shared/dates'
import { useRef, useState, type FormEvent } from 'react'
import { Confirm } from '../components/Confirm'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { yen } from '../lib/format'
import { EditWaiting } from '../components/EditWaiting'
import { Sheet } from '../components/Sheet'
import { useEditDialog } from '../components/useEditDialog'
import { fetchedOf, useEditTarget, type EditView } from '../lib/editView'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import type { Res } from '../../shared/contracts'
import { decodePaidFrom, encodePaidFrom, optionsWithCurrent } from '../lib/paidFrom'
import { must } from '../../shared/must'

/** 足すときの初めの支払元: 楽天カードの支払いは明細から入るので、明細と突き合わせない家計のお金(口座振替など) */
const NEW_PAID_FROM = encodePaidFrom({ paymentMethod: 'household_other', fromAssetId: null })

const PATH = pathOf('GET /api/recurring')
type RecurringResponse = Res<'GET /api/recurring'>
type Recurring = RecurringResponse['items'][number]
type Draft = Omit<Recurring, 'id' | 'nextOn' | 'updatedAt'> & { nextOn: string | null }

/** 保存の後に読み直す(一覧と、作った支出が出る画面) */
const refetch = () => refetchAfterSave({ predicate: (x) => x.queryKey[0] === PATH })

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  switch (e.code) {
    case 'invalid_item_category':
      return 'この商品カテゴリはやめています。ほかの商品カテゴリを選んでください。'
    case 'invalid_payment_method':
      return 'この支払元は使えません。選び直してください。'
    case 'invalid_burden':
      return 'この負担は使えません(自費の人が世帯にいないなど)。選び直してください。'
    case 'past_date':
      return '次に作る日は今日以後にしてください。'
    case 'not_found':
      return 'この登録はもう止められています(ほかの端末で止めたなど)。'
    case 'changed':
      return 'この登録は、開いた後にほかの人か毎日の自動の作成が先に直しました。閉じて開き直してから直してください。'
    default:
      return '保存できませんでした。もう一度押してください。'
  }
}

const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`

export function RecurringPage() {
  const q = useApiQuery('GET /api/recurring', {})
  // 直す小窓は開いた後に取った応答から作る(表 E)
  const edit = useEditTarget(q.data?.items, fetchedOf(q))
  const [error, setError] = useState<string | null>(null)
  const right = (
    <InfoTip label="固定費入力の説明">
        <p>毎月その日の朝に支出を自動で作ります(一覧に「自動」の印)。その月に無い日は月末に作ります。額が変わった月は、作られた支出を一覧から開いて直してください。</p>
        <p>楽天カードで払うものは楽天カードの明細から入るので、その他の家計(口座振替など)や財布から払うものを登録します。</p>
        <p>最初に作る日を空にすると、今日以後で最初のその日に作ります。</p>
    </InfoTip>
  )
  const data = q.data
  return (
    <Screen label="固定費入力" tabs={false} top={<TopBar title="固定費入力" left={{ to: '/settings', label: '設定に戻る' }} right={right} />}>
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {!data ? (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      ) : (
        <div className="panel">
          {data.items.length === 0 && <p className="note pad top">まだありません。</p>}
          {data.items.map((r) => (
            <button key={r.id} className="lrow recur" type="button" onClick={() => edit.open(r.id)}>
              <span className="mi">
                <span>
                  {r.name}
                  <br />
                  <span className="sub">
                    {r.dayOfMonth} 日 · {data.itemCategories.find((c) => c.id === r.itemCategoryId)?.name ?? ''}
                    {/* 負担は初めの値(家計費)でないときだけ出す(表 BD) */}
                    {r.burden !== DEFAULT_BURDEN && ` · ${burdenLabel(r.burden, data.people.find((p) => p.userId === r.burdenUserId)?.name ?? null)}`} · 次は {md(r.nextOn)}
                  </span>
                </span>
              </span>
              <b className="num">{yen(r.amount)}</b>
            </button>
          ))}
          {/* 足すボタンは箱の下の帯(ホームの ToDo と同じ。2026-12-03 利用者「足すボタンはヘッダーじゃなくて箱の下の方がいい」) */}
          <div className="cfoot">
            <AddButton what="固定費入力" onClick={() => edit.open('new')} />
          </div>
        </div>
      )}
      {data && <RecurringDialog view={edit.view} data={data} onClose={edit.close} onStopError={setError} />}
    </Screen>
  )
}

/** 足す・直す小窓。口が断る誤り(やめた商品カテゴリ・過ぎた日)をその場で直せるよう、応答を待ってから閉じる */
function RecurringDialog({
  view,
  data,
  onClose,
  onStopError,
}: {
  view: EditView<Recurring>
  data: RecurringResponse
  onClose: () => void
  onStopError: (message: string | null) => void
}) {
  const requestId = useRef('')
  const [error, setError] = useState<string | null>(null)
  const [confirmStop, setConfirmStop] = useState(false)
  const { open, ready } = useEditDialog(view, () => {
    setError(null)
    requestId.current = crypto.randomUUID() // 開くたびに 1 つ。押し直しても登録が 2 つにならない
  })
  // 入力を作った時の登録(表 E の E6)。送る版(baseUpdatedAt。データと照合の表 VR の VR14)もこの値
  const item = view.kind === 'edit' ? view.item : null

  const save = useMutation({
    mutationFn: async (v: Draft) => {
      if (item === null) return api.request('POST /api/recurring', {}, { clientRequestId: requestId.current, ...v })
      // 直すときの次に作る日は入力に必ずある(作るときだけ省ける)
      return api.request('PUT /api/recurring/:id', { id: item.id }, { ...v, nextOn: must(v.nextOn, '直すときの次に作る日は入力に必ずある'), baseUpdatedAt: item.updatedAt })
    },
    onSuccess: () => onClose(),
    onError: (e) => setError(errorText(e)),
    onSettled: refetch,
  })
  const qc = useQueryClient()
  // 止めるは断られて直す入力が無いので、押した時点で一覧から外して閉じ、失敗したら戻して知らせる(基盤 §2.3)
  const stop = useMutation({
    mutationFn: async (id: number) => api.request('DELETE /api/recurring/:id', { id }),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: [PATH] }) // 読み込み中の古い一覧で、外した登録が戻らないように
      onStopError(null)
      const before = qc.getQueryData<RecurringResponse>([PATH])
      qc.setQueryData<RecurringResponse>([PATH], (d) => d && { ...d, items: d.items.filter((i) => i.id !== id) })
      onClose()
      return { before }
    },
    onError: (e, _id, ctx) => {
      if (ctx?.before) qc.setQueryData([PATH], ctx.before)
      onStopError(errorText(e))
    },
    onSettled: refetch,
  })

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const nextOn = String(f.get('nextOn') ?? '') || null
    // 口と同じ規則: 日を変えたときだけ今日以後(作り残しで過ぎた日は、変えなければそのままでよい)。
    // 今日は一覧を読んだ時の日と端末の日の遅い方(開いたまま日をまたいでも、送ってから断られない)
    const now = jstDate()
    const today = now > data.today ? now : data.today
    if (nextOn !== null && nextOn !== item?.nextOn && nextOn < today) {
      setError('次に作る日は今日以後にしてください。')
      return
    }
    const burden = burdenOfKey(burdenChoices(data.people, item ?? { burden: DEFAULT_BURDEN, burdenUserId: null }), String(f.get('burden')))
    if (burden === null) {
      setError('負担を選んでください。')
      return
    }
    setError(null)
    save.mutate({
      name: String(f.get('name')).trim(),
      amount: Number(f.get('amount')),
      itemCategoryId: Number(f.get('itemCategoryId')),
      ...burden,
      ...decodePaidFrom(String(f.get('paidFrom'))),
      dayOfMonth: Number(f.get('dayOfMonth')),
      nextOn,
    })
  }

  return (
    <Sheet open={open} title={view.kind === 'new' ? '固定費入力を追加する' : '固定費入力を直す'} onClose={onClose}>
      {(view.kind === 'waiting' || view.kind === 'failed') && <EditWaiting failed={view.kind === 'failed'} onClose={onClose} />}
      {ready && (
        <form key={item?.id ?? 'new'} onSubmit={submit}>
          <label className="fld">
            <span>名前</span>
            <input name="name" required maxLength={100} placeholder="家賃" defaultValue={item?.name ?? ''} />
          </label>
          <label className="fld">
            <span>額(円)</span>
            <input name="amount" type="number" inputMode="numeric" required min={1} step={1} defaultValue={item?.amount ?? ''} />
          </label>
          <label className="fld">
            <span>商品カテゴリ</span>
            <select name="itemCategoryId" required defaultValue={item?.itemCategoryId ?? ''}>
              {item === null && <option value="">選ぶ</option>}
              {data.itemCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <BurdenSelect name="burden" people={data.people} value={item ?? { burden: DEFAULT_BURDEN, burdenUserId: null }} />
          <label className="fld">
            <span>支払元</span>
            <select name="paidFrom" required defaultValue={item ? encodePaidFrom(item) : NEW_PAID_FROM}>
              {(item ? optionsWithCurrent(data.paidFrom, item, data.paymentMethods, data.wallets) : data.paidFrom).map((p) => (
                <option key={encodePaidFrom(p)} value={encodePaidFrom(p)}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="fld">
            <span>毎月の日</span>
            <input name="dayOfMonth" type="number" inputMode="numeric" required min={1} max={31} step={1} defaultValue={item?.dayOfMonth ?? ''} />
          </label>
          <label className="fld">
            <span>{item ? '次に作る日' : '最初に作る日'}</span>
            <input name="nextOn" type="date" required={item !== null} min={item ? undefined : data.today} defaultValue={item?.nextOn ?? ''} />
          </label>
          {error && (
            <p className="ferr" role="alert">
              {error}
            </p>
          )}
          {item && (
            <button className="sbtn" type="button" disabled={stop.isPending} onClick={() => setConfirmStop(true)}>
              止める
            </button>
          )}
          <div className="sheet-actions">
            <button className="cancel" type="button" onClick={onClose}>
              やめる
            </button>
            <button className="pbtn" type="submit" disabled={save.isPending}>
              {save.isPending ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      )}
      <Confirm
        danger
        open={confirmStop}
        title="この固定費入力を止めますか?"
        body="次の月から支出を作りません。作った支出は残ります。止めた登録は戻せないので、また使うときは新しく登録します。"
        action="止める"
        busy={stop.isPending}
        onClose={() => setConfirmStop(false)}
        onAction={() => {
          setConfirmStop(false)
          if (item) stop.mutate(item.id)
        }}
      />
    </Sheet>
  )
}
