// ホーム(見本はモック 14 版・15 版の home)。正本: データと照合 §4.5・表 G・表 H、要求の集計・在庫
import { useMutation } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent } from 'react'
import { Pie, PieChart, Sector, type PieSectorShapeProps } from 'recharts'
import { jstDate } from '../../shared/dates'
import { BALANCE_MAX } from '../../shared/account'
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { useModal } from '../components/useModal'
import { MonthBar, Screen, useMonthParam } from '../components/Shell'
import { homeRows, pieSlices, type HomeRows, type Slice } from '../lib/itemCategories'
import { monthLabel, shortDate, yen } from '../lib/format'
import type { HomeResponse } from '../lib/home'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import { accountAlerts, accountRows, type Account } from '../lib/account'
import { ApiError, BAR_ERROR_TEXT, pathOf, shownInBar } from '../lib/api'
import { parseYen } from '../lib/expenseForm'

export function Home() {
  const nav = useMonthParam()
  const { month, thisMonth } = nav
  const q = useApiQuery('GET /api/home', { month })

  const top = (
    <MonthBar nav={nav} title={monthLabel(month)} layout="center" />
  )

  return (
    <Screen label="ホーム" tabs top={top}>
      {q.data ? (
        <HomeBody data={q.data} month={month} isCurrent={month === thisMonth} />
      ) : q.isError ? (
        <p className="note">読み込めませんでした。通信のある所で開き直してください。</p>
      ) : (
        <p className="note">読み込み中…</p>
      )}
    </Screen>
  )
}

function HomeBody({ data, month, isCurrent }: { data: HomeResponse; month: string; isCurrent: boolean }) {
  const rows = homeRows(data.itemCategories)
  const rest = rows.budgetTotal - rows.variableTotal
  return (
    <>
      <section className="panel" aria-label="変動費">
        <div className="summary">
          <div className="lines">
            {isCurrent && <span className="sub">{shortDate(jstDate())} 時点</span>}
            <span className="big num">{yen(rows.variableTotal)}</span>
            {rows.budgetTotal > 0 && (
              <span className="sub num">
                予算 {yen(rows.budgetTotal)} · {rest >= 0 ? <>残り <span className="good">{yen(rest)}</span></> : <>超過 <span className="bad">{yen(-rest)}</span></>}
              </span>
            )}
            <Link className="trendlink" to="/trend">
              <Icon name="chart" size={16} />
              推移
            </Link>
          </div>
          <Donut slices={pieSlices(data.itemCategories)} />
        </div>
        <ItemCategoryRows rows={rows} month={month} />
      </section>
      {/* 口座の内訳(表 AB)は今月だけ */}
      {isCurrent && <AccountPanel account={data.account} />}
      <nav className="panel" aria-label="在庫アラート・要確認">
        <Link className="lrow" to="/stock">
          <span>在庫アラート</span>
          <span>
            <b className="cnt num">{data.stockSoon.length}<span className="visually-hidden"> 件</span></b> <span className="faint">›</span>
          </span>
        </Link>
        {data.stockSoon.slice(0, 5).map((s) => (
          <Link key={s.id} className="lsub" to="/stock">
            <span className="lname">{s.name}</span>
            <span className="num soon">{s.forecast === null ? '買い置きなし' : s.forecast.daysLeft < 0 ? 'なくなる日を過ぎた' : `あと${s.forecast.daysLeft}日`}</span>
          </Link>
        ))}
        {data.stockSoon.length > 5 && (
          <Link className="lsub" to="/stock">
            <span className="faint">ほか {data.stockSoon.length - 5} 件</span>
          </Link>
        )}
        <Link className="lrow" to="/review">
          <span>要確認</span>
          <span>
            <b className="cnt num">{data.reviewCount}<span className="visually-hidden"> 件</span></b> <span className="faint">›</span>
          </span>
        </Link>
      </nav>
    </>
  )
}

function ItemCategoryRows({ rows, month }: { rows: HomeRows; month: string }) {
  return (
    <>
      <ul className="plain cgrid">
        {rows.budgetRows.map((c) => {
          const over = c.amount > c.budget
          const ratio = c.budget > 0 ? Math.round((c.amount / c.budget) * 100) : null
          return (
            <li key={c.itemCategoryId} className={`ccard${over ? ' over' : ''}`}>
              <span className="ctop">
                <span className="dot" style={{ background: `var(${c.color})` }} />
                <span className="name">{c.name}</span>
                <span className="camt">
                  <b className="num">{yen(c.amount)}</b>
                  <span className="cbud num">/ {yen(c.budget)}</span>
                </span>
              </span>
              <span className="bar" aria-hidden="true">
                <i style={{ width: `${Math.min(ratio ?? (c.amount > 0 ? 100 : 0), 100)}%`, background: `var(${c.color})` }} />
              </span>
              <span className="cunder">
                <span className="num">{ratio === null ? '' : `${ratio}%`}</span>
                <span className="num">{over ? `超過 ${yen(c.amount - c.budget)}` : `残り ${yen(c.budget - c.amount)}`}</span>
              </span>
            </li>
          )
        })}
        {rows.other && (
          <li className="ccard">
            <span className="ctop">
              <span className="dot" style={{ background: 'var(--c7)' }} />
              <span className="name">ほか</span>
              <span className="camt">
                <b className="num">{yen(rows.other.amount)}</b>
              </span>
            </span>
            <span className="cunder">
              <span>{rows.other.items.map((i) => `${i.name} ${yen(i.amount)}`).join(' · ')}</span>
            </span>
          </li>
        )}
      </ul>
      {rows.fixed && (
        <Link className="fixedline" to={`/list?month=${month}&filter=fixed`}>
          <span>
            固定費 <span className="faint">{rows.fixed.names.join('・')}</span>
          </span>
          <span className="num">
            {yen(rows.fixed.amount)} <span className="faint">›</span>
          </span>
        </Link>
      )}
    </>
  )
}

/** 円グラフ(表 G)。商品カテゴリの決まった順、塊の間に地の色の 2px の隙間(基盤 §2.2) */
function Donut({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((a, s) => a + s.value, 0)
  const top = slices.reduce<Slice | null>((a, s) => (a === null || s.value > a.value ? s : a), null)
  const label =
    total > 0 && top ? `変動費の商品カテゴリの割合。${top.name}が ${Math.round((top.value / total) * 100)}%` : '変動費はまだありません'
  // Recharts は shape を関数として呼び、props に key を入れて渡す。key は JSX の広げに混ぜられないので外す
  const Shape = ({ key: _key, ...props }: PieSectorShapeProps & { key?: unknown }) => (
    <Sector {...props} fill={undefined} stroke={undefined} style={{ fill: `var(${slices[props.index]!.color})`, stroke: 'var(--bg)', strokeWidth: 2 }} />
  )
  return (
    <div className="donut" role="img" aria-label={label}>
      {total > 0 && (
        // 飾りの絵(説明は外の role="img" の 1 つ)。Recharts の既定の押せる所(svg と円の塊の tabindex="0")を外す。押すと枠が出るため
        <PieChart width={84} height={84} accessibilityLayer={false}>
          <Pie data={slices} dataKey="value" nameKey="name" innerRadius={24} outerRadius={40} startAngle={90} endAngle={-270} isAnimationActive={false} shape={Shape} rootTabIndex={-1} />
        </PieChart>
      )}
    </div>
  )
}

const signed = (n: number) => (n < 0 ? `−${yen(-n)}` : yen(n))

/** 口座の内訳(表 AB)。へそくりを大きく出し、内訳はその場で開く。残高の更新が無ければ(AB1)入れる所だけ */
function AccountPanel({ account }: { account: Account | null }) {
  const [entering, setEntering] = useState(false)
  const enter = (
    <button className="textbtn" type="button" onClick={() => setEntering(true)}>
      残高を入れる
    </button>
  )
  let body
  if (account === null) {
    // AB1
    body = (
      <div className="savings">
        <span className="savings-label">
          へそくり
          <InfoTip label="へそくりの説明">
            <p>家計の口座の残高を入れると、結婚資金・取り置き・今月の分を除いた残りをへそくりとして出します。</p>
          </InfoTip>
        </span>
        {enter}
      </div>
    )
  } else {
    const rows = accountRows(account)
    const alerts = accountAlerts(account)
    body = (
      <>
        <div className="savings">
          <span className="savings-label">へそくり</span>
          <b className={`savings-total num${alerts.hesokuriBad ? ' bad' : ''}`}>{yen(account.hesokuri)}</b>
          <span className="sub">
            {shortDate(account.balance.recordedOn)}の残高から {enter}
          </span>
        </div>
        {alerts.shortage !== null && <p className="lrow warn">結婚資金に {yen(alerts.shortage)} 足りません</p>}
        <details className="advances">
          <summary className="lrow">
            <span className="mi">
              <span className="chev">
                <Icon name="next" size={16} />
              </span>
              内訳
            </span>
          </summary>
          <dl className="plain acct">
            {rows.sources.map((r) => (
              <div key={r.label} className="lrow sub">
                <dt>{r.label}</dt>
                <dd className="num">{signed(r.amount)}</dd>
              </div>
            ))}
            <div className="lrow">
              <dt>使える家計のお金</dt>
              <dd className="num">{signed(rows.available)}</dd>
            </div>
            {rows.reserves.map((r) => (
              <div key={r.label} className="lrow sub">
                <dt>{r.label}</dt>
                <dd className="num">{signed(r.amount)}</dd>
              </div>
            ))}
          </dl>
        </details>
      </>
    )
  }
  return (
    <>
      <section className="panel paycard" aria-label="口座の内訳">
        {body}
      </section>
      <BalanceDialog open={entering} onClose={() => setEntering(false)} />
    </>
  )
}

function balanceError(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  if (e.code === 'future_date') return '今日より後の日は入れられません。'
  return '保存できませんでした。もう一度押してください。'
}

/** 家計の口座の残高を入れる小窓(表 AD)。口が断る誤りを中に出すので、応答を待って閉じる */
function BalanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useModal(open)
  const titleId = useId()
  const amountRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setError(null)
    onClose()
  }
  const save = useMutation({
    mutationFn: (b: { recordedOn: string; amount: number }) => api.request('POST /api/account/balance', {}, b),
    onSuccess: close,
    onError: (e) => setError(balanceError(e)),
    // ホームの鍵は月の問い合わせを含む(`/api/home?month=…`)ので、前の部分で当てる(在庫の画面と同じ)
    onSettled: () => refetchAfterSave({ predicate: (x) => String(x.queryKey[0]).startsWith(pathOf('GET /api/home')) }),
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const amount = parseYen(amountRef.current?.value ?? '')
    const recordedOn = dateRef.current?.value ?? ''
    if (amount === null || amount < 0 || amount > BALANCE_MAX) return setError('残高を 0 から 100 億までの数で入れてください。')
    if (recordedOn === '') return setError('日を入れてください。')
    save.mutate({ recordedOn, amount })
  }
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      {open && (
        <form onSubmit={submit}>
          <h2 id={titleId}>家計の口座の残高</h2>
          <label className="fld">
            <span>残高(円)</span>
            <input ref={amountRef} name="amount" inputMode="numeric" required autoFocus />
          </label>
          <label className="fld">
            <span>いつの残高か</span>
            <input ref={dateRef} name="recordedOn" type="date" required defaultValue={jstDate()} max={jstDate()} />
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
