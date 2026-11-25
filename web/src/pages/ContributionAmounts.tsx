// 負担額(設定の「家族で共通」から開く)。正本: データと照合 §4.16・§1.20・表 TD
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { Screen, TopBar } from '../components/Shell'
import { useModal } from '../components/useModal'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { amountRows, monthChoices, withAmount, type Member } from '../lib/contributions'
import { currentMonth, monthLabel, yen } from '../lib/format'
import { parseBudget } from '../lib/prefs'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import type { Res } from '../../shared/contracts'

const PATH = pathOf('GET /api/contributions')
type Response = Res<'GET /api/contributions'>

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  if (e.code === 'not_found') return 'この人はもういません。読み直してください。'
  return '保存できませんでした。もう一度押してください。'
}

export function ContributionAmounts() {
  const q = useApiQuery('GET /api/contributions', {})
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)

  // 押した時点で履歴に出し、失敗したら戻して知らせる(基盤 §2.3)
  const save = useMutation({
    scope: { id: 'contribution-amount' },
    mutationFn: (v: { userId: number; fromMonth: string; contribution: number | null }) =>
      api.request('PUT /api/contributions/:userId', { userId: v.userId }, { fromMonth: v.fromMonth, contribution: v.contribution }),
    onMutate: async (v) => {
      setError(null)
      await qc.cancelQueries({ queryKey: [PATH] })
      const before = qc.getQueryData<Response>([PATH])
      if (before) {
        qc.setQueryData<Response>([PATH], {
          members: before.members.map((m) => (m.userId === v.userId ? { ...m, amounts: withAmount(m.amounts, v.fromMonth, v.contribution) } : m)),
        })
      }
      return { before }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([PATH], ctx.before)
      setError(errorText(e))
    },
    onSettled: () => refetchAfterSave({ predicate: (x) => x.queryKey[0] === PATH }),
  })

  return (
    <Screen label="負担額" tabs={false} top={<TopBar title="負担額" left={{ to: '/settings', label: '設定に戻る' }} />}>
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        q.data.members.map((m) => <MemberAmounts key={m.userId} m={m} onSave={(fromMonth, contribution) => save.mutate({ userId: m.userId, fromMonth, contribution })} />)
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}

function MemberAmounts({ m, onSave }: { m: Member; onSave: (fromMonth: string, contribution: number | null) => void }) {
  const titleId = useId()
  const [changing, setChanging] = useState(false)
  const thisMonth = currentMonth()
  const rows = amountRows(m.amounts, thisMonth)
  return (
    <section className="panel" aria-labelledby={titleId}>
      <h2>
        <span id={titleId}>{m.name}</span>
        <button className="textbtn" type="button" onClick={() => setChanging(true)} aria-label={`${m.name}の負担額を変える`}>
          変える
        </button>
      </h2>
      {rows.length > 0 ? (
        <ul className="plain" aria-label={`${m.name}の負担額の履歴`}>
          {rows.map((a) => (
            <li key={a.fromMonth} className={a.when === 'past' ? 'lrow sub' : 'lrow'}>
              <span className="mi">
                {monthLabel(a.fromMonth)}から
                {a.when === 'current' && <span className="tag ok">今</span>}
                {a.when === 'future' && <span className="tag wait">予定</span>}
              </span>
              {a.when === 'current' ? <b className="num">{a.amount === null ? 'なし' : yen(a.amount)}</b> : <span className="num">{a.amount === null ? 'なし' : yen(a.amount)}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="note">負担額がありません</p>
      )}
      <ChangeDialog open={changing} m={m} thisMonth={thisMonth} onSave={onSave} onClose={() => setChanging(false)} />
    </section>
  )
}

/** 負担額を変える小窓(いつから・毎月の額)。口が断るのは人がいないときだけなので、押した時点で履歴に出して閉じる(基盤 §2.3) */
function ChangeDialog({
  open,
  m,
  thisMonth,
  onSave,
  onClose,
}: {
  open: boolean
  m: Member
  thisMonth: string
  onSave: (fromMonth: string, contribution: number | null) => void
  onClose: () => void
}) {
  const ref = useModal(open)
  const titleId = useId()
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setError(null)
    onClose()
  }
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const amount = parseBudget(String(data.get('amount') ?? ''))
    if (amount === undefined) return setError('負担額は 0 以上の数で入れてください(空ならその月から対象にしない)。')
    onSave(String(data.get('fromMonth')), amount)
    close()
  }
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      {open && (
        <form onSubmit={submit}>
          <h2 id={titleId}>{m.name}の負担額を変える</h2>
          <label className="fld">
            <span>いつから</span>
            <select name="fromMonth" defaultValue={thisMonth}>
              {monthChoices(thisMonth, m.amounts).map((month) => (
                <option key={month} value={month}>
                  {monthLabel(month)}
                </option>
              ))}
            </select>
          </label>
          <label className="fld">
            <span>毎月の負担額(円)</span>
            <input name="amount" inputMode="numeric" autoFocus placeholder="なし" />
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
            <button className="pbtn" type="submit">
              保存
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}
