// ホーム(見本はモック 14 版・15 版の home)。正本: データと照合 §4.5・表 G・表 H、要求の集計・在庫
import { Pie, PieChart, Sector, type PieSectorShapeProps } from 'recharts'
import { jstDate } from '../../shared/dates'
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { MonthBar, Screen, useMonthParam } from '../components/Shell'
import { homeRows, pieSlices, type HomeRows, type Slice } from '../lib/itemCategories'
import { monthLabel, shortDate, yen } from '../lib/format'
import type { HomeResponse } from '../lib/home'
import { useApiQuery } from '../lib/query'
import { savingsLine } from '../lib/savings'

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
  const saved = savingsLine(data.savings)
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
      {saved && (
        <section className="panel savings" aria-label="へそくりの累計">
          <span className="savings-label">へそくりの累計</span>
          <b className={`savings-total num${saved.total < 0 ? ' bad' : ''}`}>{yen(saved.total)}</b>
          {saved.withCurrent !== null && <span className="sub num">見込み {yen(saved.withCurrent)}</span>}
        </section>
      )}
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
