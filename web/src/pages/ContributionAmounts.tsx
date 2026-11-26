// 負担額(設定の「家族で共通」から開く)。上の月の切り替えで月を選び、家族の全員のその月の負担額を並べて直す(予算の画面と同じ形)。
// 正本: データと照合 §4.16・§1.20・表 TD
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { MonthSwitch, Screen, TopBar, useMonthParam } from '../components/Shell'
import { CONTRIBUTION_MAX, effectiveAmountRow } from '../../shared/contributions'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { withAmount, type Member } from '../lib/contributions'
import { EFFECTIVE_AHEAD, fromMonthText } from '../lib/effectiveFrom'
import { monthLabel } from '../lib/format'
import { parseBudget } from '../lib/prefs'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import type { Res } from '../../shared/contracts'

const PATH = pathOf('GET /api/contributions')
type Response = Res<'GET /api/contributions'>

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度入れてください。'
  if (e.code === 'not_found') return 'この人はもういません。読み直してください。'
  return '保存できませんでした。もう一度入れてください。'
}

/** 負担額の入力欄の値: 空なら null(対象にしない)、0 から CONTRIBUTION_MAX の整数ならその額、ほかは読めない(undefined) */
function readAmount(value: string): number | null | undefined {
  const amount = parseBudget(value)
  return amount !== undefined && amount !== null && amount > CONTRIBUTION_MAX ? undefined : amount
}

export function ContributionAmounts() {
  const nav = useMonthParam({ ahead: EFFECTIVE_AHEAD })
  const { month } = nav
  const q = useApiQuery('GET /api/contributions', {})
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)

  // 入力欄を離れたら保存(予算と同じ)。押した時点で画面に出し、失敗したら戻して知らせる(基盤 §2.3)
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

  // 読めない値が入力欄に残っていれば月を移らない(MonthSwitch)
  const amountsRef = useRef<HTMLElement>(null)
  const unreadableText = (name: string) => `${name}: 負担額は 0 から 1 億までの数で入れてください(空ならこの月から対象にしない)。`
  const onUnreadable = (input: HTMLInputElement) => {
    const m = q.data?.members.find((x) => `contrib-${x.userId}` === input.id)
    if (m) setError(unreadableText(m.name))
  }

  const onBlur = (m: Member, current: number | null, value: string) => {
    const amount = readAmount(value)
    if (amount === undefined) return setError(unreadableText(m.name))
    if (amount !== current) save.mutate({ userId: m.userId, fromMonth: month, contribution: amount })
  }

  return (
    <Screen
      label="負担額"
      tabs={false}
      top={
        <TopBar
          title="負担額"
          left={{ to: '/settings', label: '設定に戻る' }}
          right={
            <InfoTip label="負担額の説明">
              <p>入れた額はこの月から効き、次に額を変えた月の前まで続きます。前の月はそのままです。</p>
              <p>空にすると、この月から振込の対象にしません。</p>
            </InfoTip>
          }
        />
      }
    >
      <MonthSwitch nav={nav} fields={amountsRef} readable={(v) => readAmount(v) !== undefined} onUnreadable={onUnreadable} />
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        <section className="panel" ref={amountsRef} aria-label={`${monthLabel(month)}の負担額`}>
          {q.data.members.map((m) => {
            const row = effectiveAmountRow(m.amounts, month)
            const current = row?.amount ?? null
            const id = `contrib-${m.userId}`
            return (
              <div key={m.userId} className="lrow contrib">
                <span className="mi">
                  <label htmlFor={id}>
                    {m.name}
                    <br />
                    {/* この月の額がどの月から続いているか */}
                    <span className="sub">{fromMonthText(row?.fromMonth ?? null, month)}</span>
                  </label>
                </span>
                <span className="yen">
                  <span aria-hidden="true">¥</span>
                  {/* key: 月を移したとき・保存の失敗で戻したとき・読み直したときに、入力欄を今の額から作り直す */}
                  <input
                    key={`${m.userId}:${month}:${current}`}
                    id={id}
                    inputMode="numeric"
                    defaultValue={current === null ? '' : current.toLocaleString('en-US')}
                    placeholder="なし"
                    onBlur={(e) => onBlur(m, current, e.currentTarget.value)}
                  />
                </span>
              </div>
            )
          })}
        </section>
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}
