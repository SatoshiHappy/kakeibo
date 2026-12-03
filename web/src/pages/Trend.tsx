// 月ごとの推移(見本はモック 14 版の trend。特別費の印・額の札・凡例は 2026-11-20 のユーザー指示で外した = 表 G の G4 がモックより優先)。正本: データと照合 §4.1・表 G
import { CategoryName } from '../components/CategoryName'
import { useState, type CSSProperties, type MouseEvent } from 'react'
import { useSearchParams } from 'react-router'
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps, type TooltipValueType } from 'recharts'
import { Screen, TopBar } from '../components/Shell'
import { trend, type ItemCategoryAmount, type TrendPoint } from '../lib/itemCategories'
import { currentMonth, monthLabel, yen } from '../lib/format'
import { useApiQuery } from '../lib/query'
import { axisTicks, manYen, monthBreakdown, monthRows, periodMonths, savingsBreakdown, savingsLine, type NamedItemCategory, type SavingsMonth } from '../lib/trend'
import { must } from '../../shared/must'

const PERIODS = [6, 12, 24] as const
type TrendResponse = { points: TrendPoint[]; lastMonth: ItemCategoryAmount[]; itemCategories: NamedItemCategory[]; savings: SavingsMonth[]; savingsTotal: number }
const short = (m: string) => `${Number(m.slice(5, 7))}月`

/**
 * グラフは押して操作するものでない(値は role="img" の説明と下の表で読める)ので、押してもフォーカスを取らせない。
 * Recharts は層に tabindex="-1" を付け、帯の無い所を押すとその層がフォーカスを取る(押す所によって枠が出る)。
 * 押した時のフォーカスの移動だけを止める(額の札は mousemove・touch で出るので止まらない)
 */
const noFocus = (e: MouseEvent) => e.preventDefault()

export function Trend() {
  const [n, setN] = useState<(typeof PERIODS)[number]>(6)
  const to = currentMonth()
  const months = periodMonths(to, n)
  const q = useApiQuery('GET /api/summary/trend', { from: must(months[0], '期間は 1 か月以上'), to })
  const [picked, setPicked] = useState(to)
  // 設定から開いたら設定へ、ホームのグラフから開いたらホームへ戻る
  const [search] = useSearchParams()
  const back = search.get('from') === 'settings' ? ({ to: '/settings', label: '設定に戻る' } as const) : ({ to: '/', label: 'ホームに戻る' } as const)

  return (
    <Screen label="推移" tabs={false} top={<TopBar title="推移" left={back} />}>
      <div className="seg" role="group" aria-label="期間">
        {PERIODS.map((p) => (
          <button key={p} type="button" aria-pressed={n === p} onClick={() => setN(p)}>
            {p}か月
          </button>
        ))}
      </div>
      {q.data ? (
        <TrendBody data={q.data} months={months} picked={months.includes(picked) ? picked : to} onPick={setPicked} />
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}

function TrendBody({ data, months, picked, onPick }: { data: TrendResponse; months: string[]; picked: string; onPick: (m: string) => void }) {
  const t = trend(months, data.points, data.lastMonth)
  const rows = monthRows(months, data.points)
  const stackTop = (i: number) => t.bands.reduce((a, b) => a + must(b.values[i], '帯は月の数だけ値を持つ'), 0)
  // 横軸の値は年つきの YYYY-MM(24 か月では「11月」が 2 回出るので、字は tickFormatter で月だけにする)
  const chartData = months.map((m, i) => ({ month: m, ...Object.fromEntries(t.bands.map((b) => [b.key, must(b.values[i], '帯は月の数だけ値を持つ')])), total: stackTop(i) }))
  const ticks = axisTicks(t.maxStack)
  // 縦軸の幅: 目盛りの字(11px)が切れないよう、いちばん長い字に合わせる(34px より狭くしない)
  const yWidth = Math.max(34, Math.max(...ticks.map((v) => manYen(v).length)) * 8 + 8)
  const breakdown = monthBreakdown(picked, data.points, data.itemCategories)
  const isCurrent = picked === currentMonth()
  const saved = savingsLine(months, data.savings)
  const pickedSaved = savingsBreakdown(data.savings.find((s) => s.month === picked))
  const first = must(months[0], '期間は 1 か月以上')
  const last = must(months.at(-1), '期間は 1 か月以上')
  const top = `${short(first)}〜${monthLabel(last)}`

  return (
    <>
      <section className="panel" aria-label="変動費の推移">
        <h2>
          <span>変動費 · {monthLabel(first)}〜{short(last)}</span>
        </h2>
        <div className="trendchart" role="img" aria-label={`${top}の変動費の積み上げ。値は下の表`} onMouseDown={noFocus}>
          <ResponsiveContainer width="100%" height={180}>
            {/* 値は外の role="img" の説明と下の表で読める。Recharts の既定のキーボードの層(svg の tabindex="0")は、押すとフォーカスの枠が出るので外す */}
            <ComposedChart data={chartData} margin={{ top: 12, right: 8, bottom: 0, left: 0 }} accessibilityLayer={false}>
              <CartesianGrid vertical={false} style={{ stroke: 'var(--border)' }} />
              <XAxis dataKey="month" tickFormatter={short} tickLine={false} axisLine={false} padding={{ left: 28, right: 28 }} tick={{ fontSize: 11, style: { fill: 'var(--muted)' } }} interval="preserveStartEnd" />
              <YAxis width={yWidth} tickLine={false} axisLine={false} ticks={ticks} domain={[0, must(ticks.at(-1), '目盛りは空でない')]} tickFormatter={manYen} tick={{ fontSize: 11, style: { fill: 'var(--muted)' } }} />
              <Tooltip cursor={{ style: { stroke: 'var(--faint)' } }} content={(p) => <TrendTip p={p} bands={t.bands.map((b) => b.key)} names={new Map(t.bands.map((b) => [b.key, b.name]))} />} />
              {/* 商品カテゴリの帯を積む(月をまたいで累計しない)。帯の間は地の色の 2px の隙間(dataviz の印の決まり) */}
              {t.bands.map((b) => (
                <Area key={b.key} dataKey={b.key} name={b.name} stackId="s" type="linear" isAnimationActive={false} activeDot={false} className="band" style={{ '--band': `var(${b.color})` } as CSSProperties} />
              ))}
              <Line dataKey="total" name="合計" type="linear" isAnimationActive={false} dot={false} activeDot={{ r: 4, style: { fill: 'var(--fg)', stroke: 'var(--bg)', strokeWidth: 2 } }} style={{ fill: 'none', stroke: 'var(--fg)', strokeWidth: 2 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <ul className="plain legend">
          {t.bands.map((b) => (
            <li key={b.key}>
              <CategoryName name={b.name} color={b.color} />
            </li>
          ))}
          <li>
            <span className="line" style={{ background: 'var(--fg)' }} />
            合計
          </li>
        </ul>
      </section>

      <section className="panel scrollx" aria-label="月ごとの表">
        <table className="mtable">
          <thead>
            <tr>
              <th scope="col">月</th>
              <th scope="col" className="r">変動費</th>
              <th scope="col" className="r">前月比</th>
              <th scope="col" className="r">特別費</th>
            </tr>
          </thead>
          <tbody>
            {[...rows].reverse().map((r) => (
              <tr key={r.month} className={r.month === picked ? 'cur' : undefined}>
                <th scope="row">
                  {/* 今月は 2 段目に小さく「途中」。読み上げは名前で「2026年11月(途中)」と区切る */}
                  <button
                    className="rowbtn"
                    type="button"
                    aria-label={`${monthLabel(r.month)}${r.month === currentMonth() ? '(途中)' : ''}`}
                    aria-pressed={r.month === picked}
                    onClick={() => onPick(r.month)}
                  >
                    {monthLabel(r.month)}
                    {r.month === currentMonth() && <span className="sub rowsub">途中</span>}
                  </button>
                </th>
                <td className="r num">
                  <b>{yen(r.variable)}</b>
                </td>
                <td className={`r num${r.diff !== null && r.diff > 0 ? ' up' : ''}`}>{r.diff === null ? '' : `${r.diff > 0 ? '+' : r.diff < 0 ? '−' : ''}${Math.abs(r.diff).toLocaleString('en-US')}`}</td>
                <td className="r num">{r.extra !== 0 ? yen(r.extra) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {saved && <SavingsPanel line={saved} total={data.savingsTotal} />}

      <section className="panel" aria-label={`${monthLabel(picked)}の内訳`}>
        <h2>
          <span>
            {short(picked)}の内訳{isCurrent ? '(途中)' : ''}
          </span>
        </h2>
        {pickedSaved && (
          <ul className="plain bdown savedrows">
            {pickedSaved.saved && (
              <li>
                <span className="sub num">
                  予算 {yen(pickedSaved.saved.budget)} · 使った {yen(pickedSaved.saved.spent)}
                </span>
                <span>
                  {pickedSaved.saved.estimated && <span className="sub">見込み </span>}
                  <b className={`num ${pickedSaved.saved.saved < 0 ? 'bad' : 'good'}`}>{signedYen(pickedSaved.saved.saved)}</b>
                </span>
              </li>
            )}
            {pickedSaved.withdrawn !== null && (
              <li>
                <span>へそくりから使った</span>
                {/* 使った分は累計から引くので負で出す(返品が上回った月は累計が増えるので正) */}
                <b className={`num ${pickedSaved.withdrawn > 0 ? 'bad' : 'good'}`}>{signedYen(-pickedSaved.withdrawn)}</b>
              </li>
            )}
          </ul>
        )}
        {breakdown.length === 0 ? (
          <p className="note pad">この月の変動費はありません。</p>
        ) : (
          <ul className="plain bdown">
            {breakdown.map((b) => (
              <li key={b.id}>
                <span>{b.name}</span>
                <b className="num">{yen(b.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

const signedYen = (n: number) => (n < 0 ? yen(n) : `+${yen(n)}`)

/** 予算残の累計の線(表 I。ホームのへそくり = 口座の内訳とは別の数字。見本はモックの案 A)。終わった月は実線と面、今月の見込みは点線 */
function SavingsPanel({ line, total }: { line: NonNullable<ReturnType<typeof savingsLine>>; total: number }) {
  const { data, ticks, estimate } = line
  const yWidth = Math.max(34, Math.max(...ticks.map((v) => manYen(v).length)) * 8 + 8)
  return (
    <section className="panel" aria-label="予算残の累計">
      <h2>
        {/* 額は数え始めからの累計。期間を変えても変わらない */}
        <span>予算残の累計</span>
        <span className={`num${total < 0 ? ' bad' : ''}`}>{yen(total)}</span>
      </h2>
      <div className="trendchart savingschart" onMouseDown={noFocus} role="img" aria-label={`予算残の累計の線。今の累計は ${yen(total)}${estimate ? `、今月の見込みは ${yen(estimate.value)}` : ''}。月ごとの額は内訳`}>
        <ResponsiveContainer width="100%" height={160}>
          <ComposedChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} style={{ stroke: 'var(--border)' }} />
            <XAxis dataKey="month" tickFormatter={short} tickLine={false} axisLine={false} padding={{ left: 28, right: 28 }} tick={{ fontSize: 11, style: { fill: 'var(--muted)' } }} interval="preserveStartEnd" />
            <YAxis width={yWidth} tickLine={false} axisLine={false} ticks={ticks} domain={[must(ticks[0], '目盛りは空でない'), must(ticks.at(-1), '目盛りは空でない')]} tickFormatter={manYen} tick={{ fontSize: 11, style: { fill: 'var(--muted)' } }} />
            <Tooltip cursor={{ style: { stroke: 'var(--faint)' } }} content={(p) => <SavingsTip p={p} />} />
            <Area dataKey="solid" type="linear" isAnimationActive={false} connectNulls={false} baseValue={0} className="saved" dot={{ r: 4 }} activeDot={{ r: 5 }} />
            <Line dataKey="est" type="linear" isAnimationActive={false} connectNulls={false} className="savedest" dot={(p) => (p.index === estimate?.index && p.cx != null && p.cy != null ? <circle key={`e${p.index}`} cx={p.cx} cy={p.cy} r={4} className="estdot" /> : <g key={`e${p.index}`} />)} activeDot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {estimate && (
        <ul className="plain legend">
          <li>
            <span className="line dashed" />
            見込み {yen(estimate.value)}
          </li>
        </ul>
      )}
    </section>
  )
}

function SavingsTip({ p }: { p: TooltipContentProps<TooltipValueType, string | number> }) {
  const [hit] = p.payload ?? []
  if (!p.active || !hit) return null
  const row = hit.payload as { month: string; solid: number | null; est: number | null }
  const v = row.solid ?? row.est
  if (v === null) return null
  return (
    <div className="tip">
      <b>
        {short(row.month)} {yen(v)}
      </b>
      {row.solid === null && <span>見込み</span>}
    </div>
  )
}

function TrendTip({ p, bands, names }: { p: TooltipContentProps<TooltipValueType, string | number>; bands: string[]; names: Map<string, string> }) {
  const [hit] = p.payload ?? []
  if (!p.active || !hit) return null
  const row = hit.payload as Record<string, number | string>
  const sum = Number(row.total)
  return (
    <div className="tip">
      <b>
        {short(String(row.month))} {yen(sum)}
      </b>
      {[...bands].reverse().map((k) =>
        Number(row[k]) > 0 ? (
          <span key={k}>
            {names.get(k)} {yen(Number(row[k]))}
          </span>
        ) : null,
      )}
    </div>
  )
}
