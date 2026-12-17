// 振込(下のタブの 4 つ目)。正本: データと照合 §4.15・表 TR・表 TM・表 TD
import { useMutation } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Celebration } from '../components/Celebration'
import { Confirm } from '../components/Confirm'
import { Icon } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { MonthBar, Screen } from '../components/Shell'
import { useMonthParam } from '../components/useMonthParam'
import { Sheet } from '../components/Sheet'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { carriedLabel, diffText, homeMonth, latestMonth, monthCard, monthNumber, nextView, type Member } from '../lib/contributions'
import { parseYen } from '../lib/expenseForm'
import { currentMonth, monthLabel, shortDate, yen } from '../lib/format'
import { jstDate } from '../../shared/dates'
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
  const thisMonth = currentMonth()
  // 開いたときの月(表 TM の注)。端末に残った応答は古いことがあるので、開いた後の最初の読み込みが終わるまでは最新の応答から出し直し、
  // 終わったら固定する(振り込んだを記録しても見ている月にとどまる)。staleTime 0 なので開くたびに読みに行き、失敗でも isFetchedAfterMount になる
  const live = q.data ? homeMonth(q.data.members, thisMonth) : undefined
  // 読み込みの前に操作した(月を移した・振り込んだ・取り消す)ときも、その時点で固定する(操作の後に見ている月を動かさない)
  const [fixedHome, setFixedHome] = useState<string | null>(null)
  if (fixedHome === null && q.isFetchedAfterMount && live !== undefined) setFixedHome(live)
  const freeze = () => {
    if (fixedHome === null && live !== undefined) setFixedHome(live)
  }
  const base = useMonthParam({ home: fixedHome ?? live, latest: q.data ? latestMonth(q.data.members, thisMonth) : undefined })
  const nav = { ...base, go: (m: string) => (freeze(), base.go(m)) }
  const { month } = nav
  // お祝いを出す回数(表 CB の CB2 の記録ごとに 1 増やす。増えるたびに出す = §4.15)
  const [celebrations, setCelebrations] = useState(0)
  const celebrate = () => setCelebrations((n) => n + 1)

  return (
    <Screen
      label="振込"
      tabs
      swipe={nav}
      top={
        <MonthBar
          nav={nav}
          title={`${monthLabel(month)}分`}
          layout="center"
          aside={
            <InfoTip label="振込の説明">
              <p>負担額から、自分の財布で立て替えた分を引いた額が、家計の口座へ振り込む額です。</p>
              <p>旅行・引っ越しなどの特別費は、誰が払ったかによらず、その月の負担額の比で分けた自分の分を足します。</p>
              <p>自費の商品は、誰が払ったかによらず、その人の振込に全額を足します。</p>
              <p>振り込んだら「振り込んだ」で実際の額を記録します。多く・少なく振り込んだ差と、後から入れた立て替えは次の振込に入ります。</p>
              <p>負担額は設定の「負担額」で、何月から効くかを付けて入れます。</p>
            </InfoTip>
          }
        />
      }
    >
      {q.data ? (
        // 月ごとに作り直す(取り消しの誤り・立て替えの開閉を別の月へ持ち越さない)
        q.data.members.map((m) => <MemberCard key={`${m.userId}:${month}`} m={m} month={month} go={nav.go} onAction={freeze} onRecorded={celebrate} />)
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
      <Celebration count={celebrations} />
    </Screen>
  )
}

/** 表 TM の 1 人分のカード */
function MemberCard({ m, month, go, onAction, onRecorded }: { m: Member; month: string; go: (month: string) => void; onAction: () => void; onRecorded: () => void }) {
  const titleId = useId()
  const [recording, setRecording] = useState(false)
  const [undoing, setUndoing] = useState<{ month: string; createdAt: string } | null>(null)
  const [undoError, setUndoError] = useState<string | null>(null)
  const undo = useMutation({
    mutationFn: (p: { month: string; createdAt: string }) => api.request('DELETE /api/contributions/:userId/payments/:month', { userId: m.userId, month: p.month, createdAt: p.createdAt }),
    onSuccess: () => setUndoing(null),
    // 断られたら小窓を閉じてカードの下に出す(読み直した内容から押し直す。古いバージョンのまま押し直させない)
    onError: (e) => {
      setUndoing(null)
      setUndoError(errorText(e))
    },
    onSettled: refetch,
  })
  const card = monthCard(m, month)
  const head = (badge?: ReactNode) => (
    <header className="payhead">
      <h2 id={titleId}>{m.name}</h2>
      {badge}
    </header>
  )
  let body: ReactNode
  switch (card.kind) {
    case 'noContribution': // TM2
      body = (
        <Link className="lrow" to="/contribution-amounts">
          <span className="mi">負担額がありません</span>
          <span className="sub">負担額を入れる ›</span>
        </Link>
      )
      break
    case 'none': // TM4
      body = <p className="note pad">この月の振込の記録はありません</p>
      break
    case 'earlier': // TM5
      body = (
        <div className="lrow">
          <span className="mi">{monthNumber(card.month)}月分の振込がまだです</span>
          <button className="textbtn" type="button" onClick={() => go(card.month)}>
            {monthNumber(card.month)}月分へ
          </button>
        </div>
      )
      break
    case 'due': {
      // TM3 = 表 TR の TR2〜TR4
      const view = nextView(card.next)
      body = (
        <>
          <div className="payamount">
            <span className="amt">
              <span className="sub">振り込む額</span>
              <b className="num">{yen(view.shown)}</b>
            </span>
            <button className="mini" type="button" onClick={() => (onAction(), setUndoError(null), setRecording(true))}>
              振り込んだ
            </button>
          </div>
          <Breakdown name={m.name} due={m.contribution ?? 0} prevMonth={card.prevMonth} b={card.next} />
          {view.carry !== null && <p className="note pad top">引く額が負担額より {yen(view.carry)} 多いので、0 円で「振り込んだ」を保存すると、次の振込から引きます。</p>}
        </>
      )
      break
    }
    case 'recorded': {
      // TM1
      const r = card.record
      const diff = diffText(card.diff)
      body = (
        <>
          <div className="payamount">
            <span className="amt">
              <span className="sub">振り込んだ額</span>
              <b className="num">{yen(r.paid)}</b>
            </span>
            {card.latest && (
              <button className="textbtn" type="button" onClick={() => (onAction(), setUndoError(null), setUndoing({ month: r.month, createdAt: r.createdAt }))}>
                記録を消す
              </button>
            )}
          </div>
          <Breakdown name={m.name} due={r.due} prevMonth={card.prevMonth} b={r} />
          {diff !== null && (
            <>
              <div className="lrow">
                <span>振り込む額</span>
                <span className="num">{yen(card.shownExpected)}</span>
              </div>
              <p className="lrow warn">{diff}</p>
            </>
          )}
        </>
      )
      break
    }
  }
  // 小窓はカードの外に置く(カードの最後の行の角を丸めるため。小窓は top layer に出るので置き場で見え方は変わらない)
  return (
    <>
      <section className="panel paycard" aria-labelledby={titleId}>
        {head(card.kind === 'recorded' ? <span className="tag ok">振込済み {shortDate(jstDate(new Date(card.record.createdAt)))}</span> : undefined)}
        {body}
        {undoError && (
          <p className="ferr pad" role="alert">
            {undoError}
          </p>
        )}
      </section>
      {card.kind === 'due' && <RecordDialog open={recording} m={m} month={card.next.month} initialPaid={nextView(card.next).initialPaid} onClose={() => setRecording(false)} onRecorded={onRecorded} />}
      <Confirm
        danger
        open={undoing !== null}
        title={undoing ? `${monthNumber(undoing.month)}月分の振込の記録を消しますか?` : ''}
        body="消すと、振り込む額はこの月分から出し直します。"
        action="消す"
        busy={undo.isPending}
        onAction={() => undoing && undo.mutate(undoing)}
        onClose={() => setUndoing(null)}
      />
    </>
  )
}

type Parts = Pick<Member['payments'][number], 'carried' | 'advanceChange' | 'extraChange' | 'personalChange' | 'advances' | 'extras'>

/** 内訳(負担額・繰り越し・特別費の上乗せ・自費の上乗せ・立て替え)。上乗せ・立て替えの一覧はその場で開く(表 TM の注) */
function Breakdown({ name, due, prevMonth, b }: { name: string; due: number; prevMonth: string | null; b: Parts }) {
  const label = carriedLabel(b.carried, prevMonth)
  return (
    <>
      <div className="lrow">
        <span>負担額</span>
        <span className="num">{yen(due)}</span>
      </div>
      {label && (
        <div className="lrow">
          <span>{label}</span>
          <span className="num">{signedYen(b.carried)}</span>
        </div>
      )}
      {/* 表 TX: 特別費と自費の上乗せは別の行(2026-12-18 利用者「自費の上乗せで分けたら」)。増減も一覧も無ければ出さない(特別費・自費の無い月) */}
      {[
        { title: '特別費の上乗せ', change: b.extraChange, rows: b.extras.filter((x) => !x.personal), value: (x: Parts['extras'][number]) => `${yen(x.share)} / ${yen(x.amount)}` },
        // 自費は全額がその人の分なので、分と額を並べない
        { title: '自費の上乗せ', change: b.personalChange, rows: b.extras.filter((x) => x.personal), value: (x: Parts['extras'][number]) => yen(x.share) },
      ].map(
        (g) =>
          (g.change !== 0 || g.rows.length > 0) && (
            <ListRow
              key={g.title}
              title={g.title}
              amount={g.change}
              listLabel={`${name}の${g.title}`}
              rows={g.rows.map((x) => ({ id: x.expenseId, occurredOn: x.occurredOn, storeName: x.storeName, value: g.value(x) }))}
            />
          ),
      )}
      <ListRow
        title="立て替え"
        amount={-b.advanceChange}
        listLabel={`${name}の立て替え`}
        rows={b.advances.map((a) => ({ id: a.expenseId, occurredOn: a.occurredOn, storeName: a.storeName, value: yen(a.amount) }))}
      />
    </>
  )
}

/** 内訳の 1 行。一覧があれば押すとその場で開き、支出へ移れる */
function ListRow({ title, amount, listLabel, rows }: { title: string; amount: number; listLabel: string; rows: { id: number; occurredOn: string; storeName: string; value: string }[] }) {
  const shown = <span className="num">{signedYen(amount)}</span>
  if (rows.length === 0)
    return (
      <div className="lrow">
        <span>{title}</span>
        {shown}
      </div>
    )
  return (
    <details className="advances">
      <summary className="lrow">
        <span className="mi">
          <span className="chev">
            <Icon name="next" size={16} />
          </span>
          {title} <span className="sub">{rows.length} 件</span>
        </span>
        {shown}
      </summary>
      <ul className="plain" aria-label={listLabel}>
        {rows.map((r) => (
          <li key={r.id}>
            <Link className="lrow sub" to={`/expenses/${r.id}`}>
              <span>
                <span className="num">{shortDate(r.occurredOn)}</span> {r.storeName || '店名なし'}
              </span>
              <span className="num">{r.value} ›</span>
            </Link>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** 振り込んだ額を記録する小窓。口が断る誤り(ほかの端末の記録)を中に出すので、応答を待って閉じる */
function RecordDialog({ open, m, month, initialPaid, onClose, onRecorded }: { open: boolean; m: Member; month: string; initialPaid: number; onClose: () => void; onRecorded: () => void }) {
  const amountRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  // 閉じるときに誤りを消す(開き直したときに前の誤りを出さない)
  const close = () => {
    setError(null)
    onClose()
  }
  const save = useMutation({
    mutationFn: (paid: number) => api.request('POST /api/contributions/:userId/payments', { userId: m.userId }, { month, paid }),
    // 表 CB: その人のその月分の初めての記録だけお祝いを出す(取り消して入れ直した記録では口が false を返す)
    onSuccess: (res) => {
      close()
      if (res.firstRecord) onRecorded()
    },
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
    <Sheet open={open} title={`${m.name}の${monthNumber(month)}月分の振込`} onClose={close}>
      <form onSubmit={submit}>
          <label className="fld">
            <span>振り込んだ額(円)</span>
            <input ref={amountRef} name="paid" inputMode="numeric" required defaultValue={initialPaid.toLocaleString('en-US')} />
          </label>
          {error && (
            <p className="ferr" role="alert">
              {error}
            </p>
          )}
          <div className="sheet-actions">
            <button className="cancel" type="button" onClick={close}>
              やめる
            </button>
            <button className="pbtn" type="submit" disabled={save.isPending}>
              {save.isPending ? '保存中…' : '保存'}
            </button>
          </div>
      </form>
    </Sheet>
  )
}
