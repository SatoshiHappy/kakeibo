// 商品カテゴリごとの総計(見本はモック 14 版の totals)。正本: 要求「商品カテゴリごとの総計」・データと照合 §4.4
import { keepPreviousData } from '@tanstack/react-query'
import { useState } from 'react'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { currentMonth, monthLabel, yen } from '../lib/format'
import { useApiQuery } from '../lib/query'
import { totalsByKind, totalsSummary } from '../lib/trend'
import { monthChoices, pickMonth, type MonthRange } from '../lib/totalsRange'

export function Totals() {
  const thisMonth = currentMonth()
  // 既定は今月の 1 か月(2026-12-03 利用者)
  const [range, setRange] = useState<MonthRange>({ from: thisMonth, to: thisMonth })
  // 期間を切り替える間も前の応答を出しておく(前の選びが消えないように)
  const q = useApiQuery('GET /api/summary/totals', range, { placeholderData: keepPreviousData })
  const summary = q.data ? totalsSummary(q.data.itemCategories) : null
  const months = monthChoices(q.data?.firstMonth ?? null, thisMonth)
  const picker = (side: keyof MonthRange, label: string) => (
    <label className="fld">
      <span>{label}</span>
      <select value={range[side]} onChange={(e) => setRange(pickMonth(range, side, e.currentTarget.value))}>
        {months.map((m) => (
          <option key={m} value={m}>
            {monthLabel(m)}
          </option>
        ))}
      </select>
    </label>
  )
  const info = (
    <InfoTip label="医療費控除の目安">
      <p>医療費控除の目安: 1 月から 12 月までを選び、医療の合計が 10 万円(所得が 200 万円未満なら所得の 5%)を超えるか。</p>
    </InfoTip>
  )

  return (
    <Screen label="商品カテゴリごとの合計" tabs={false} top={<TopBar title="商品カテゴリごとの合計" left={{ to: '/settings', label: '設定に戻る' }} right={info} />}>
      <div className="range" role="group" aria-label="期間">
        {picker('from', '始めの月')}
        {picker('to', '終わりの月')}
      </div>
      {summary && (
        <section className="panel" aria-label="合計">
          <h2>
            <span>合計</span>
            <span className="num">{yen(summary.total)}</span>
          </h2>
          <ul className="plain bdown">
            <li>
              <b>変動費＋固定費</b>
              <b className="num">{yen(summary.living)}</b>
            </li>
            {summary.kinds.map((k) => (
              <li key={k.kind}>
                <span>{k.label}</span>
                <span className="num">{yen(k.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {q.data ? (
        totalsByKind(q.data.itemCategories).map((g) => (
          <section key={g.kind} className="panel" aria-label={g.label}>
            <h2>
              <span>{g.label}</span>
              <span className="num">{yen(g.total)}</span>
            </h2>
            <ul className="plain bdown">
              {g.rows.map((r) => (
                <li key={r.itemCategoryId}>
                  <span>{r.name}</span>
                  {r.amount !== 0 ? <b className="num">{yen(r.amount)}</b> : <span className="faint">—</span>}
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
    </Screen>
  )
}
