// ホーム(見た目.md §6。正のモック = docs/work/2026120302_ホームの見た目とToDo/outputs/モック_ホーム.html。ずれた画面は不正)。
// 正本: データと照合 §4.5・表 H・表 AB、見た目.md の表 TH・表 TO・表 TF・表 TP、要求.md「家族の ToDo」
import { useMutation } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { addDays, addMonths, jstDate } from '../../shared/dates'
import { BALANCE_MAX } from '../../shared/account'
import { Icon } from '../components/Icon'
import { TodoCard } from '../components/TodoCard'
import { InfoTip } from '../components/InfoTip'
import { useModal } from '../components/useModal'
import { MonthArrows, Screen } from '../components/Shell'
import { useMonthParam, type MonthNav } from '../components/useMonthParam'
import { homeRows, type HomeRows } from '../lib/itemCategories'
import { shortDate, weekdayName, yen } from '../lib/format'
import { refetchHome, type HomeResponse } from '../lib/home'
import { heroView } from '../lib/hero'
import { useLiveTodos } from '../lib/live'
import { openCamera } from '../lib/camera'
import { api, queryClient, useApiQuery } from '../lib/query'
import { accountAlerts, accountRows, type Account } from '../lib/account'
import { ApiError, BAR_ERROR_TEXT, shownInBar } from '../lib/api'
import { parseYen } from '../lib/expenseForm'


export function Home() {
  const nav = useMonthParam()
  const { month, thisMonth } = nav
  const q = useApiQuery('GET /api/home', { month })
  // ほかの家族が ToDo を書いたら読み直す(開いている間だけ。要求.md「家族の ToDo」のリアルタイム)。
  // 自分の保存の途中に来た知らせ(自分の書き込みの知らせを含む)は飛ばす(保存の後の読み直しが、その時点までの変更を読む)
  useLiveTodos(() => {
    if (queryClient.isMutating() === 0) void refetchHome()
  })
  return (
    <Screen label="ホーム" tabs top={null}>
      <div className="home">
        {q.data ? (
          <HomeBody data={q.data} nav={nav} isCurrent={month === thisMonth} />
        ) : (
          <>
            <Hero nav={nav} rows={null} />
            <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
          </>
        )}
      </div>
    </Screen>
  )
}

function HomeBody({ data, nav, isCurrent }: { data: HomeResponse; nav: MonthNav; isCurrent: boolean }) {
  const rows = homeRows(data.itemCategories)
  return (
    <>
      <Hero nav={nav} rows={rows} />
      <TodoCard todos={data.todos} members={data.members} month={nav.month} />
      <BudgetCard rows={rows} month={nav.month} />
      {/* 口座の内訳(表 AB)は今月だけ */}
      {isCurrent && <AccountPanel account={data.account} />}
      <StockCard data={data} />
      {/* 押すとすぐカメラを開き、撮る画面へ移る(フッターの「撮る」と同じ = lib/camera.ts) */}
      <Link className="main-btn" to="/capture" onClick={openCamera}>
        <Icon name="camera" />
        レシートを撮る
      </Link>
    </>
  )
}

/** 今日の日付の行(過ぎた月は月末で締めた日) */
function dateLine(month: string, isCurrent: boolean) {
  const day = isCurrent ? jstDate() : `${addMonths(month, 1)}-01`
  const shown = isCurrent ? day : addDays(day, -1)
  const text = `${Number(shown.slice(5, 7))}月${Number(shown.slice(8, 10))}日`
  return isCurrent ? `${text} ${weekdayName(shown)}曜日` : `${text} で締め`
}

/** 今月の面(表 TH)。薄緑の面の下の縁だけを波にする(見た目.md §4 の 1) */
function Hero({ nav, rows }: { nav: MonthNav; rows: HomeRows | null }) {
  const { month } = nav
  const isCurrent = month === nav.thisMonth
  const monthName = `${Number(month.slice(5, 7))}月`
  const h = rows && heroView({ used: rows.variableTotal, budget: rows.budgetTotal, isCurrent, monthName })
  return (
    <section className="hero" aria-label="今月">
      <div className="hdate">{dateLine(month, isCurrent)}</div>
      <div className="month-row">
        <MonthArrows {...nav}>
          <b>{monthName}</b>
        </MonthArrows>
      </div>
      {h && rows && (
        <>
          <div className="httl">{h.title}</div>
          <div className="restrow">
            <div className={`rest${h.over ? ' over' : ''}`}>
              {h.lead && <span className="ato">{h.lead}</span>}
              <span className="num">{yen(h.amount)}</span>
            </div>
            {h.perDay !== null && (
              <span className="perday num">
                {yen(h.perDay)}
                <small>/日</small>
              </span>
            )}
          </div>
          {h.meter !== null && (
            <div className="meter" aria-hidden="true">
              <i style={{ inlineSize: `${h.meter}%` }} />
            </div>
          )}
          <div className="used num">
            <span>
              使った {yen(rows.variableTotal)}
              {rows.budgetTotal > 0 && ` / 予算 ${yen(rows.budgetTotal)}`}
            </span>
            <Link to="/trend">推移 ›</Link>
          </div>
        </>
      )}
    </section>
  )
}


// ---- 予算・へそくり・在庫 ----

/** 予算(表 H): 品目ごとに 点・名前・使った額 / 予算・淡いバー・%・残り。予算の無い品目は「ほか」の 1 行。最後に固定費 */
function BudgetCard({ rows, month }: { rows: HomeRows; month: string }) {
  return (
    <section className="card" aria-labelledby="bud-h">
      <div className="chead">
        <h2 id="bud-h">予算</h2>
        <span className="sub">{Number(month.slice(5, 7))}月</span>
      </div>
      <ul className="dashlist">
        {rows.budgetRows.map((c) => {
          const over = c.amount > c.budget
          const ratio = c.budget > 0 ? Math.round((c.amount / c.budget) * 100) : null
          return (
            <li key={c.itemCategoryId} className={`brow${over ? ' over' : ''}`} style={{ '--c': `var(${c.color})` } as React.CSSProperties}>
              <span className="ctop">
                <span className="dot" style={{ background: 'var(--c)' }} />
                <span className="name">{c.name}</span>
                <span className="amt">{yen(c.amount)}</span>
                <span className="of">/ {yen(c.budget)}</span>
              </span>
              <span className="hbar" aria-hidden="true">
                <i style={{ inlineSize: `${Math.min(ratio ?? (c.amount > 0 ? 100 : 0), 100)}%` }} />
              </span>
              <span className="under num">
                <span>{ratio === null ? '' : `${ratio}%`}</span>
                <span>{over ? `超過 ${yen(c.amount - c.budget)}` : `残り ${yen(c.budget - c.amount)}`}</span>
              </span>
            </li>
          )
        })}
        {rows.other && (
          <li className="brow">
            <span className="ctop">
              <span className="dot" style={{ background: 'var(--c7)' }} />
              <span className="name">ほか</span>
              <span className="amt">{yen(rows.other.amount)}</span>
            </span>
            <span className="under">
              <span>{rows.other.items.map((i) => `${i.name} ${yen(i.amount)}`).join(' · ')}</span>
            </span>
          </li>
        )}
      </ul>
      {rows.fixed && (
        <Link className="fixed-row dashtop" to={`/list?month=${month}&filter=fixed`}>
          <span>固定費</span>
          <span className="num">{yen(rows.fixed.amount)} ›</span>
        </Link>
      )}
    </section>
  )
}

function StockCard({ data }: { data: HomeResponse }) {
  return (
    <nav className="card" style={{ paddingBlock: 2 }} aria-label="在庫アラート・要確認">
      <ul className="dashlist" style={{ margin: 0 }}>
        <li>
          <Link className="link-row" to="/stock">
            <span>在庫アラート</span>
            <b>
              {data.stockSoon.length}
              <span className="visually-hidden"> 件</span> ›
            </b>
          </Link>
          {data.stockSoon.slice(0, 5).map((s) => (
            <Link key={s.id} className="stock-row" to="/stock">
              <span>{s.name}</span>
              <span className="soon num">{s.forecast === null ? '買い置きなし' : s.forecast.daysLeft < 0 ? 'なくなる日を過ぎた' : `あと${s.forecast.daysLeft}日`}</span>
            </Link>
          ))}
          {data.stockSoon.length > 5 && (
            <Link className="stock-row" to="/stock">
              <span className="faint">ほか {data.stockSoon.length - 5} 件</span>
            </Link>
          )}
        </li>
        <li>
          <Link className="link-row" to="/review">
            <span>要確認</span>
            <b>
              {data.reviewCount}
              <span className="visually-hidden"> 件</span> ›
            </b>
          </Link>
        </li>
      </ul>
    </nav>
  )
}

/** へそくりの計算式(AB1・AB2〜AB4 の両方。各行の式は内訳の行の i ボタン) */
function HesokuriTip() {
  return (
    <InfoTip label="へそくりの計算式">
      <p>へそくり = 口座残高 − もしもの時のお金 − 結婚資金 − 固定費 − 今月の支出 + 振込予定 − 取り置き − 残り予算</p>
    </InfoTip>
  )
}

/** 口座の内訳(表 AB)。へそくりを大きく出し、内訳はその場で開く。残高の更新が無ければ(AB1)入れる所だけ */
function AccountPanel({ account }: { account: Account | null }) {
  const [entering, setEntering] = useState(false)
  const enter = (
    <button className="textbtn green" type="button" onClick={() => setEntering(true)}>
      残高を入れる
    </button>
  )
  const alerts = account && accountAlerts(account)
  return (
    <>
      <section className="card pad" aria-labelledby="hes-h">
        <div className="chead">
          <span className="infoline">
            <h2 id="hes-h">へそくり</h2>
            <HesokuriTip />
          </span>
          {account && <span className="sub num">{shortDate(account.balance.recordedOn)}の残高から</span>}
        </div>
        <div className="hes">
          {account && alerts ? <b className={`num${alerts.hesokuriBad ? ' bad' : ''}`}>{yen(account.hesokuri)}</b> : <span />}
          {enter}
        </div>
        {alerts?.shortage != null && <p className="hwarn">結婚資金に {yen(alerts.shortage)} 足りません</p>}
        {account && (
          <details>
            <summary className="hsum dashtop">内訳</summary>
            <dl className="hacct">
              {accountRows(account).map((r) => (
                <div key={r.label}>
                  <dt className="infoline">
                    {r.label}
                    {r.formula !== null && (
                      <InfoTip label={`${r.label}の計算式`}>
                        <p>{r.formula}</p>
                      </InfoTip>
                    )}
                  </dt>
                  <dd className="num">{yen(r.amount)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </section>
      <BalanceDialog open={entering} onClose={() => setEntering(false)} />
    </>
  )
}

function balanceError(e: unknown): string {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度押してください。'
  return '保存できませんでした。もう一度押してください。'
}

/** 家計の口座の残高を入れる小窓(表 AD)。口が断る誤りを中に出すので、応答を待って閉じる */
function BalanceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useModal(open)
  const titleId = useId()
  const amountRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setError(null)
    onClose()
  }
  const save = useMutation({
    mutationFn: (b: { amount: number }) => api.request('POST /api/account/balance', {}, b),
    onSuccess: close,
    onError: (e) => setError(balanceError(e)),
    // ホームの鍵は月の問い合わせを含む(`/api/home?month=…`)ので、前の部分で当てる(在庫の画面と同じ)
    onSettled: refetchHome,
  })
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const amount = parseYen(amountRef.current?.value ?? '')
    if (amount === null || amount < 0 || amount > BALANCE_MAX) return setError('残高を 0 から 100 億までの数で入れてください。')
    save.mutate({ amount })
  }
  return (
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} onClose={close}>
      {open && (
        <form onSubmit={submit}>
          <h2 id={titleId}>今日の家計の口座の残高</h2>
          <label className="fld">
            <span>残高(円)</span>
            <input ref={amountRef} name="amount" inputMode="numeric" required autoFocus />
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
