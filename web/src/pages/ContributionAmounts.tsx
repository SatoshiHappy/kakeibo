// 負担額(設定の「家族で共通」から開く)。正本: データと照合 §4.16・§1.20・表 TD
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { Screen, TopBar } from '../components/Shell'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { monthChoices, withAmount, type Member } from '../lib/contributions'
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
        q.data.members.map((m) => <MemberAmounts key={m.userId} m={m} onSave={(fromMonth, contribution, saved) => save.mutate({ userId: m.userId, fromMonth, contribution }, { onSuccess: saved })} onInvalid={setError} />)
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}

function MemberAmounts({
  m,
  onSave,
  onInvalid,
}: {
  m: Member
  /** saved = 保存が通ったとき(入力欄を空にする。断られたら入れた値を残して押し直せるように) */
  onSave: (fromMonth: string, contribution: number | null, saved: () => void) => void
  onInvalid: (text: string) => void
}) {
  const titleId = useId()
  const thisMonth = currentMonth()
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    const amount = parseBudget(String(data.get('amount') ?? ''))
    if (amount === undefined) return onInvalid(`${m.name}: 負担額は 0 以上の数で入れてください(空ならその月から対象にしない)。`)
    onSave(String(data.get('fromMonth')), amount, () => form.reset())
  }
  return (
    <section className="panel" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <span>{m.name}</span>
      </h2>
      {m.amounts.length > 0 ? (
        <ul className="plain" aria-label={`${m.name}の負担額の履歴`}>
          {m.amounts.map((a) => (
            <li key={a.fromMonth} className="lrow sub">
              <span>{monthLabel(a.fromMonth)}から</span>
              <span className="num">{a.amount === null ? 'なし' : yen(a.amount)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="note">負担額がありません</p>
      )}
      <form onSubmit={submit} aria-label={`${m.name}の負担額を足す`}>
        <div className="frow2">
          <label className="frow">
            <span>いつから</span>
            <select name="fromMonth" defaultValue={thisMonth}>
              {monthChoices(thisMonth, m.amounts).map((month) => (
                <option key={month} value={month}>
                  {monthLabel(month)}
                </option>
              ))}
            </select>
          </label>
          <label className="frow">
            <span>毎月</span>
            <input name="amount" inputMode="numeric" placeholder="なし" aria-label="毎月の負担額(円)" />
          </label>
        </div>
        <div className="row2 pad">
          <button className="pbtn" type="submit">
            保存
          </button>
        </div>
      </form>
    </section>
  )
}
