// 確かめる(見本はモック 14 版の review)。正本: データと照合 表 L・§4.9
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Confirm } from '../components/Confirm'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { shortDate, yen } from '../lib/format'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import { cardOf, confirmOf, type Action, type Card, type ReviewResponse } from '../lib/review'
import { must } from '../../shared/must'

const PATH = pathOf('GET /api/review')
type Search = { statementRow: number } | { expense: number }

const refetchAll = () =>
  refetchAfterSave({
    predicate: (q) => {
      const k = String(q.queryKey[0])
      return k === PATH || k.startsWith(pathOf('GET /api/home')) || k.startsWith(pathOf('GET /api/expenses'))
    },
  })

function errorText(e: unknown) {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  if (e.code === 'statement_row_already_linked') return 'その明細はもう別の支出に紐づけられています。先にそちらで外してください。'
  if (e.code === 'wallet_with_statement') return 'この支出は財布から払った(立て替え)ことになっています。カードで払ったなら、先に支出を開いて支払元を楽天カードに直してください。'
  if (e.code === 'not_found' || e.code === 'not_free') return 'もう片づいた項目です。'
  if (e.code === 'changed') return 'ほかの人が支出か明細を直したので、差が変わりました。読み直した額で確かめてください。'
  return '保存できませんでした。もう一度押してください。'
}

/** 口を 1 つ以上呼ぶ(「別の買い物」は並んだ組を全部) */
async function run(a: Action) {
  switch (a.kind) {
    case 'link':
      return api.request('POST /api/review/link', {}, { statementRowId: a.statementRowId, expenseId: a.expenseId })
    case 'reject':
      for (const p of a.pairs) await api.request('POST /api/review/reject', {}, p)
      return
    case 'none':
      return api.request('POST /api/review/none', {}, { statementRowId: a.statementRowId })
    case 'ackNoStatement':
      return api.request('POST /api/review/ack-no-statement', {}, { expenseId: a.expenseId })
    case 'ackDiff':
      return api.request('POST /api/review/ack-diff', {}, { expenseId: a.expenseId, diff: a.diff })
    default:
      throw new Error(`not_an_api_action:${a.kind}`)
  }
}

export function Review() {
  const q = useApiQuery('GET /api/review', {})
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState<{ card: Card; by: Search } | null>(null)

  // 押したらカードを先に消し、失敗したら戻して知らせる(基盤 §2.3)
  const act = useMutation({
    mutationFn: ({ action }: { card: Card; action: Action }) => run(action),
    onMutate: async ({ card }) => {
      setError(null)
      await qc.cancelQueries({ queryKey: [PATH] })
      const before = qc.getQueryData<ReviewResponse>([PATH])
      if (before) qc.setQueryData<ReviewResponse>([PATH], { ...before, items: before.items.filter((i) => cardOf(i, before.paymentMethods).key !== card.key) })
      return { before }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([PATH], ctx.before)
      setError(errorText(e))
    },
    onSettled: refetchAll,
  })

  // 決まる操作は確かめの小窓を出してから送る(消す・捨てると同じ形。2026-11-17 ユーザー回答)
  const [pending, setPending] = useState<{ card: Card; action: Action } | null>(null)
  const onAction = (card: Card, a: Action) => {
    if (a.kind === 'edit') navigate(`/expenses/${a.expenseId}?from=review`)
    else if (a.kind === 'search') setSearch({ card, by: a.by })
    else setPending({ card, action: a })
  }
  const confirm = pending ? confirmOf(pending.action) : null

  const cards = q.data ? q.data.items.map((i) => cardOf(i, q.data.paymentMethods)) : []
  const right = (
    <>
      <InfoTip label="要確認の説明">
        <p>楽天カードの明細とレシートを自動で紐づけられなかったもの。色の付いた所が食い違いです。</p>
      </InfoTip>
      <Link className="textbtn" to="/import">
        明細の取り込み
      </Link>
    </>
  )
  return (
    <Screen label="要確認" tabs={false} top={<TopBar title={q.data ? `要確認(${cards.length})` : '要確認'} left={{ to: '/settings', label: '設定に戻る' }} right={right} />}>
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        cards.length === 0 ? (
          <p className="note">要確認はありません。</p>
        ) : (
          cards.map((c) => <ReviewCard key={c.key} card={c} onAction={(a) => onAction(c, a)} />)
        )
      ) : q.isError ? (
        <p className="note">読み込めませんでした。通信のある所で開き直してください。</p>
      ) : (
        <p className="note">読み込み中…</p>
      )}
      <SearchDialog
        target={search}
        onClose={() => setSearch(null)}
        onPick={(statementRowId, expenseId) => {
          const card = must(search, '選べるのは探す窓が開いている間').card
          setSearch(null)
          setPending({ card, action: { kind: 'link', statementRowId, expenseId, label: '紐づける' } })
        }}
      />
      <Confirm
        open={confirm !== null}
        title={confirm?.title ?? ''}
        body={confirm?.body ?? ''}
        action={pending?.action.label ?? ''}
        busy={act.isPending}
        onClose={() => setPending(null)}
        onAction={() => {
          if (pending) act.mutate(pending)
          setPending(null)
        }}
      />
    </Screen>
  )
}

function ReviewCard({ card, onAction }: { card: Card; onAction: (a: Action) => void }) {
  const titleId = useId()
  return (
    <section className="rcard" aria-labelledby={titleId}>
      <h2 className="rq" id={titleId}>
        {card.question}
      </h2>
      <table className="ctable">
        <colgroup>
          <col style={{ width: 62 }} />
          <col style={{ width: 46 }} />
          <col />
          <col style={{ width: 70 }} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">出どころ</span>
            </th>
            <th scope="col">日付</th>
            <th scope="col">店</th>
            <th scope="col" className="r">
              額
            </th>
          </tr>
        </thead>
        <tbody>
          {card.records.map((r, i) => (
            <tr key={i} className={r.faint ? 'faint' : undefined}>
              <th scope="row">{r.label}</th>
              <td className={r.diffDate ? 'diff' : undefined}>
                {r.date}
                {r.diffDate && <span className="visually-hidden">(違う)</span>}
              </td>
              <td>{r.name}</td>
              <td className={`r num${r.diffAmount ? ' diff' : ''}`}>
                {r.amount}
                {r.diffAmount && <span className="visually-hidden">(違う)</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rwhy">{card.why}</p>
      <div className="ract">
        {card.actions.map((a, i) => (
          <button key={i} className={i === 0 ? 'softbtn' : 'plainbtn'} type="button" onClick={() => onAction(a)}>
            {a.label}
          </button>
        ))}
      </div>
    </section>
  )
}

/** 探して足す(§4.9): 明細データからは人の支出を、人の支出からは明細データを選ぶ */
function SearchDialog({ target, onClose, onPick }: { target: { card: Card; by: Search } | null; onClose: () => void; onPick: (statementRowId: number, expenseId: number) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (target && !d.open) d.showModal()
    if (!target && d.open) d.close()
  }, [target])
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={onClose}>
      {target && <SearchBody by={target.by} titleId={titleId} onPick={onPick} />}
      <div className="sheet-actions one">
        <button className="sbtn" type="button" onClick={onClose}>
          やめる
        </button>
      </div>
    </dialog>
  )
}

function SearchBody({ by, titleId, onPick }: { by: Search; titleId: string; onPick: (statementRowId: number, expenseId: number) => void }) {
  const isStatementRow = 'statementRow' in by
  const q = useApiQuery('GET /api/review/search', isStatementRow ? { statementRow: by.statementRow, expense: undefined } : { statementRow: undefined, expense: by.expense })
  // 応答は問い合わせに合わせて支出の候補か明細データの候補のどちらか一方
  const found = q.data
  const rows = isStatementRow
    ? (found && 'expenses' in found ? found.expenses : []).map((e) => ({ key: e.id, date: e.occurredOn, name: e.storeName || '店名なし', amount: e.amount, pick: () => onPick(by.statementRow, e.id) }))
    : (found && 'statementRows' in found ? found.statementRows : []).map((c) => ({ key: c.id, date: c.occurredOn, name: c.description, amount: c.amount, pick: () => onPick(c.id, (by as { expense: number }).expense) }))
  return (
    <>
      <h2 id={titleId}>{isStatementRow ? 'この明細に紐づける支出を選ぶ' : 'この支出に足す明細データを選ぶ'}</h2>
      {!q.data ? (
        <p className="note">{q.isError ? '読み込めませんでした。' : '読み込み中…'}</p>
      ) : rows.length === 0 ? (
        <p className="note">当たるものはありません。</p>
      ) : (
        <ul className="plain picklist">
          {rows.map((r) => (
            <li key={r.key}>
              <button className="pickrow" type="button" onClick={r.pick}>
                <span className="num">{shortDate(r.date)}</span>
                <span className="pname">{r.name}</span>
                <b className="num">{yen(r.amount)}</b>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
