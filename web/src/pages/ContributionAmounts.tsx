// 負担額(設定の「家族で共通」から開く)。上の月の帯で月を選び、家族の全員のその月の負担額を並べて直す(予算の画面と同じ形)。
// 正本: データと照合 §4.16・§1.20・表 TD
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { addMonths } from '../../shared/dates'
import { useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { Icon } from '../components/Icon'
import { Screen, TopBar, useMonthParam } from '../components/Shell'
import { CONTRIBUTION_MAX, effectiveAmountRow } from '../../shared/contributions'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { amountSource, withAmount, type Member } from '../lib/contributions'
import { monthLabel } from '../lib/format'
import { parseBudget } from '../lib/prefs'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import type { Res } from '../../shared/contracts'

const PATH = pathOf('GET /api/contributions')
type Response = Res<'GET /api/contributions'>
/** 先の月の負担額も入れられるように、月の帯は 12 か月先まで進める */
const AHEAD = 12

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度入れてください。'
  if (e.code === 'not_found') return 'この人はもういません。読み直してください。'
  return '保存できませんでした。もう一度入れてください。'
}

const sourceText = (s: ReturnType<typeof amountSource>) => (s.kind === 'none' ? 'まだ入れていない' : s.kind === 'this' ? 'この月から' : `${monthLabel(s.fromMonth)}から`)

export function ContributionAmounts() {
  const nav = useMonthParam({ ahead: AHEAD })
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

  const goMonth = (m: string) => {
    // iPhone の Safari は押してもフォーカスが動かないので、入力欄を作り直す前に離れさせて保存する
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    nav.go(m)
  }

  const onBlur = (m: Member, current: number | null, value: string) => {
    const amount = parseBudget(value)
    if (amount === undefined || (amount !== null && amount > CONTRIBUTION_MAX)) return setError(`${m.name}: 負担額は 0 から 1 億までの数で入れてください(空ならこの月から対象にしない)。`)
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
      {/* 月の切り替え(題の帯の戻ると並べない)。移る前に入力欄を離れさせ、入れかけの額をその月で保存する */}
      <div className="monthsw">
        <button className="iconbtn" type="button" aria-label="前の月" onClick={() => goMonth(addMonths(month, -1))}>
          <Icon name="back" />
        </button>
        <b>{monthLabel(month)}</b>
        <button className="iconbtn" type="button" aria-label="次の月" disabled={month >= nav.latest} onClick={() => goMonth(addMonths(month, 1))}>
          <Icon name="next" />
        </button>
      </div>
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        <section className="panel" aria-label={`${monthLabel(month)}の負担額`}>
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
                    <span className="sub">{sourceText(amountSource(row, month))}</span>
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
