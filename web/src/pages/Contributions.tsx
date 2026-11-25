// 振込(下のタブの 4 つ目)。正本: データと照合 §4.15・表 TR・表 TD
import { useMutation } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Confirm } from '../components/Confirm'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { useModal } from '../components/useModal'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { monthNumber, nextView, type Member } from '../lib/contributions'
import { parseYen } from '../lib/expenseForm'
import { shortDate, yen } from '../lib/format'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'

const PATH = pathOf('GET /api/contributions')
/** 正は +、負は −(内訳の行) */
const signedYen = (n: number) => (n > 0 ? `+${yen(n)}` : n < 0 ? `−${yen(-n)}` : yen(0))
const refetch = () => refetchAfterSave({ predicate: (x) => x.queryKey[0] === PATH })

function errorText(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  switch (e.code) {
    case 'month_mismatch':
      return 'ほかの端末で記録か負担額が変わっていました。読み直したので、月と額を確かめてもう一度押してください。'
    case 'no_contribution':
      return '負担額がありません。設定の「負担額」で入れてください。'
    case 'not_latest':
      return '取り消せるのは最後の月の記録だけです。'
    case 'not_found':
      return 'この記録はもうありません(ほかの端末で取り消したなど)。'
    case 'changed':
      return 'ほかの端末でこの記録が入れ直されていました。読み直したので、確かめてからもう一度押してください。'
    default:
      return '保存できませんでした。もう一度押してください。'
  }
}

export function Contributions() {
  const q = useApiQuery('GET /api/contributions', {})

  return (
    <Screen
      label="振込"
      tabs
      top={
        <TopBar
          title="振込"
          right={
            <InfoTip label="振込の説明">
              <p>負担額から、自分の財布で立て替えた分を引いた額が、次に家計の口座へ振り込む額です。</p>
              <p>振り込んだら「振り込んだ」で実際の額を記録します。多く・少なく振り込んだ差と、後から入れた立て替えは次の額に入ります。</p>
              <p>負担額は設定の「負担額」で、何月から効くかを付けて入れます。</p>
            </InfoTip>
          }
        />
      }
    >
      {q.data ? (
        q.data.members.map((m) => <MemberPanel key={m.userId} m={m} />)
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}

function MemberPanel({ m }: { m: Member }) {
  const titleId = useId()
  const [recording, setRecording] = useState(false)
  const [detail, setDetail] = useState(false)
  const [undoing, setUndoing] = useState<{ month: string; createdAt: string } | null>(null)
  const [undoError, setUndoError] = useState<string | null>(null)
  const undo = useMutation({
    mutationFn: (p: { month: string; createdAt: string }) => api.request('DELETE /api/contributions/:userId/payments/:month', { userId: m.userId, month: p.month, createdAt: p.createdAt }),
    onSuccess: () => setUndoing(null),
    // 断られたら小窓を閉じて行の下に出す(読み直した一覧から押し直す。古い版のまま押し直させない)
    onError: (e) => {
      setUndoing(null)
      setUndoError(errorText(e))
    },
    onSettled: refetch,
  })
  const view = m.next ? nextView(m.next) : null
  return (
    <section className="panel" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <span>{m.name}</span>
      </h2>
      {m.next === null && (
        <Link className="lrow" to="/contribution-amounts">
          <span className="mi">負担額がありません</span>
          <span className="sub">負担額を入れる ›</span>
        </Link>
      )}
      {m.next && view && (
        <>
          <div className="lrow">
            <span className="mi">
              <b>{monthNumber(m.next.month)} 月分の振込</b>
            </span>
            <b className="num big">{yen(view.shown)}</b>
          </div>
          {/* 立て替えの合計だけを出し、内訳と立て替えの一覧は押して開く(2026-11-26 ユーザー指摘) */}
          <button className="lrow recur" type="button" onClick={() => setDetail(true)} aria-label={`${m.name}の立て替え ${yen(m.next.advanceChange)}。内訳と立て替えの一覧を開く`}>
            <span className="mi">立て替え</span>
            <span className="sub">
              <span className="num">{yen(m.next.advanceChange)}</span> ›
            </span>
          </button>
          {view.carry !== null && <p className="note">引く額が負担額より {yen(view.carry)} 多いので、この月は 0 円で「振り込んだ」を記録すると、次の月の振込から引きます。</p>}
          <div className="pad">
            <button className="pbtn wide" type="button" onClick={() => (setUndoError(null), setRecording(true))}>
              振り込んだ
            </button>
          </div>
          <DetailDialog open={detail} m={m} next={m.next} shown={view.shown} onClose={() => setDetail(false)} />
          <RecordDialog open={recording} m={m} month={m.next.month} initialPaid={view.initialPaid} onClose={() => setRecording(false)} />
        </>
      )}
      {undoError && (
        <p className="ferr" role="alert">
          {undoError}
        </p>
      )}
      {m.payments.length > 0 && (
        <ul className="plain" aria-label={`${m.name}の振込の記録`}>
          {m.payments.map((p, i) => (
            <li key={p.month} className="lrow sub">
              <span>
                {p.month.replace('-', '/')} 分 {yen(p.paid)}
                {p.paid !== p.due && `(負担額 ${yen(p.due)})`}
              </span>
              {i === 0 && (
                <button className="textbtn" type="button" onClick={() => (setUndoError(null), setUndoing({ month: p.month, createdAt: p.createdAt }))}>
                  取り消す
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Confirm
        danger
        open={undoing !== null}
        title={undoing ? `${monthNumber(undoing.month)} 月分の振込の記録を取り消しますか?` : ''}
        body="取り消すと、次に振り込む額はこの月分から出し直します。"
        action="取り消す"
        busy={undo.isPending}
        onAction={() => undoing && undo.mutate(undoing)}
        onClose={() => setUndoing(null)}
      />
    </section>
  )
}

/** 次に振り込む額の内訳と、前の振込の後に入れた・直した立て替えの一覧(表 TR)。見るだけの小窓 */
function DetailDialog({ open, m, next, shown, onClose }: { open: boolean; m: Member; next: NonNullable<Member['next']>; shown: number; onClose: () => void }) {
  const ref = useModal(open)
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  // 開いたときは閉じるに置く(showModal は最初の押せる所 = 立て替えの行に置いて枠を出すため、開いた後に移す)
  useEffect(() => {
    if (open) closeRef.current?.focus()
  }, [open])
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={onClose}>
      {open && (
        <div>
          <h2 id={titleId}>
            {m.name}の {monthNumber(next.month)} 月分の内訳
          </h2>
          <ul className="plain" aria-label="内訳">
            <li className="lrow sub">
              <span>負担額</span>
              <span className="num">{yen(m.contribution ?? 0)}</span>
            </li>
            {next.carried !== 0 && (
              <li className="lrow sub">
                <span>前の振込からの繰り越し</span>
                <span className="num">{signedYen(next.carried)}</span>
              </li>
            )}
            <li className="lrow sub">
              <span>立て替え</span>
              <span className="num">{signedYen(-next.advanceChange)}</span>
            </li>
            <li className="lrow">
              <b>振り込む額</b>
              <b className="num">{yen(shown)}</b>
            </li>
          </ul>
          <h3 className="subhead">前の振込の後に入れた・直した立て替え</h3>
          {next.advances.length > 0 ? (
            <ul className="plain" aria-label="立て替えの一覧">
              {next.advances.map((a) => (
                <li key={a.expenseId}>
                  <Link className="lrow sub" to={`/expenses/${a.expenseId}`}>
                    <span>
                      {shortDate(a.occurredOn)} {a.storeName || '店名なし'}
                    </span>
                    <span className="num">{yen(a.amount)} ›</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="note">ありません</p>
          )}
          <div className="sheet-actions one">
            <button ref={closeRef} className="sbtn" type="button" onClick={onClose}>
              閉じる
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}

/** 振り込んだ額を記録する小窓。口が断る誤り(ほかの端末の記録)を中に出すので、応答を待って閉じる */
function RecordDialog({ open, m, month, initialPaid, onClose }: { open: boolean; m: Member; month: string; initialPaid: number; onClose: () => void }) {
  const ref = useModal(open)
  const titleId = useId()
  const amountRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  // 閉じるときに誤りを消す(開き直したときに前の誤りを出さない)
  const close = () => {
    setError(null)
    onClose()
  }
  const save = useMutation({
    mutationFn: (paid: number) => api.request('POST /api/contributions/:userId/payments', { userId: m.userId }, { month, paid }),
    onSuccess: close,
    onError: (e) => setError(errorText(e)),
    onSettled: refetch,
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const paid = parseYen(amountRef.current?.value ?? '')
    if (paid === null || paid < 0) return setError('振り込んだ額を 0 以上の数で入れてください。')
    save.mutate(paid)
  }
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      {open && (
        <form onSubmit={submit}>
          <h2 id={titleId}>
            {m.name}の {monthNumber(month)} 月分の振込
          </h2>
          <label className="fld">
            <span>振り込んだ額(円)</span>
            <input ref={amountRef} name="paid" inputMode="numeric" required autoFocus defaultValue={initialPaid.toLocaleString('en-US')} />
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
