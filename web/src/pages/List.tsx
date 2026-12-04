// 一覧(見本はモック 14 版の list)。正本: データと照合 §4.8・表 W
import { useState } from 'react'
import { Link } from 'react-router'
import { Icon, type IconName } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { MonthBar, Screen } from '../components/Shell'
import { useMonthParam } from '../components/useMonthParam'
import { byDay, dayLabel, listHead, matches, rowMark, type Filter, type ListExpense, type ListResponse } from '../lib/expenseList'
import { yen } from '../lib/format'
import { paidFromLabel } from '../lib/paidFrom'
import { useApiQuery } from '../lib/query'
import { ORIGIN_RULES } from '../../shared/origins'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'すべて' },
  { key: 'fixed', label: '固定費' },
  { key: 'uncategorized', label: '未分類' },
  { key: 'waiting', label: '明細待ち' },
]

const PAY_ICON: Record<string, IconName> = { rakuten_card: 'card', credit: 'card', other_card: 'card', cash: 'cash', emoney: 'ic' } // ほかは名前を字で出す
const MARK: Record<string, { icon: IconName; cls: string } | undefined> = {
  W1: { icon: 'clock', cls: 'st-wait' },
  W3: { icon: 'ok', cls: 'st-ok' },
  W4: { icon: 'alert', cls: 'st-warn' },
  W5: { icon: 'doc', cls: 'st-wait' },
  // 確認済み(W6・W7)は明細と一致(W3)と形を変える(色だけで分けない)
  W6: { icon: 'check', cls: 'st-wait' },
  W7: { icon: 'check', cls: 'st-wait' },
}

export function List() {
  const nav = useMonthParam()
  const { month, params } = nav
  const q = useApiQuery('GET /api/expenses', { month })
  // ホームの「固定費」の行から来たら固定費で絞って始める(?filter=fixed。ほかの値は「すべて」)
  const [filter, setFilter] = useState<Filter>(() => (params.get('filter') === 'fixed' ? 'fixed' : 'all'))
  const head = q.data ? listHead(q.data.amounts) : null

  const top = (
    <MonthBar
      title={
        <>
          <span className="sub">{Number(month.slice(0, 4))}年</span>
          {Number(month.slice(5, 7))}月の支出
        </>
      }
      nav={nav}
      layout="twoLine"
      aside={
        head !== null && (
          <span className="hsum">
            <span className="hvar">
              <span className="faint">変動費</span>
              <b className="num">{yen(head.variable)}</b>
            </span>
            <span className="faint">
              特別費 <span className="num">{yen(head.extra)}</span>
            </span>
          </span>
        )
      }
    />
  )

  return (
    <Screen label="一覧" tabs top={top} swipe={nav}>
      {q.data ? (
        <ListBody data={q.data} filter={filter} onFilter={setFilter} />
      ) : q.isError ? (
        <p className="note">読み込めませんでした。通信のある所で開き直してください。</p>
      ) : (
        <p className="note">読み込み中…</p>
      )}
    </Screen>
  )
}

function ListBody({ data, filter, onFilter }: { data: ListResponse; filter: Filter; onFilter: (f: Filter) => void }) {
  const shown = data.expenses.filter((e) => matches(filter, e, data))
  const names = [...new Set(data.expenses.filter((e) => ORIGIN_RULES[e.origin].byPerson).map((e) => e.registeredBy))]
  return (
    <>
      <div className="listtools">
        <div className="chips" role="group" aria-label="絞り込み">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => onFilter(f.key)}>
              {f.label} <span className="num">{data.expenses.filter((e) => matches(f.key, e, data)).length}</span>
            </button>
          ))}
        </div>
        <InfoTip label="印の見方">
          <Legend names={names} />
        </InfoTip>
      </div>
      {shown.length === 0 ? (
        <p className="note">{data.expenses.length === 0 ? 'この月の支出はまだありません。' : '当たる支出はありません。'}</p>
      ) : (
        byDay(shown).map((d) => (
          <section key={d.date} aria-label={dayLabel(d.date)}>
            <h2 className="dayhead">
              <span>{dayLabel(d.date)}</span>
              <span className="dayend">
                <span className="num">{yen(d.total)}</span>
                {/* その日の日付で手で入力を開く(イレギュラーな手直し。2026-12-04 利用者がモック C を承認) */}
                <Link className="dayadd" to={`/expenses/new?on=${d.date}`} aria-label={`${dayLabel(d.date)}に手で入力`}>
                  <Icon name="plus" size={16} />
                </Link>
              </span>
            </h2>
            <ul className="plain group">
              {d.expenses.map((e) => (
                <li key={e.id}>
                  <Row e={e} data={data} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  )
}

/** 一覧の行の印の見方(i の中に出す) */
function Legend({ names }: { names: string[] }) {
  return (
    <div className="iconlegend">
      <span><Icon name="card" size={13} />カード</span>
      <span><Icon name="cash" size={13} />現金</span>
      <span><Icon name="ic" size={13} />電子マネー</span>
      {names.map((n) => (
        <span key={n}>
          <span className="who">{n.slice(0, 1)}</span>
          {n}
        </span>
      ))}
      <span className="st-wait"><Icon name="doc" size={13} />未登録</span>
      <span className="st-wait"><Icon name="clock" size={13} />明細待ち</span>
      <span className="st-ok"><Icon name="ok" size={13} />明細と一致</span>
      <span className="st-warn"><Icon name="alert" size={13} />差あり</span>
      <span className="st-wait"><Icon name="check" size={13} />確認済み</span>
    </div>
  )
}

function Row({ e, data }: { e: ListExpense; data: ListResponse }) {
  const cat = new Map(data.itemCategories.map((c) => [c.id, c]))
  const mark = rowMark(e, data.paymentMethods)
  const m = MARK[mark.row]
  const payLabel = paidFromLabel(e, data.paymentMethods, data.wallets)
  // 人の財布(立て替え)は誰の財布かを字で出す。アイコンは決済方法の印なので財布には使わない
  const payIcon = e.fromAssetId === null ? PAY_ICON[e.paymentMethod] : undefined
  const warn = e.itemCategoryIds.some((id) => cat.get(id)?.systemRole === 'uncategorized')
  const kind: IconName = !ORIGIN_RULES[e.origin].byPerson ? 'card' : e.recurring ? 'repeat' : e.receiptId !== null ? 'camera' : 'pencil'
  return (
    <Link className="erow" to={`/expenses/${e.id}`}>
      <span className="ithumb" aria-hidden="true">
        <Icon name={kind} size={18} />
      </span>
      <span className="emain">
        <span className="store">
          {e.storeName || '店名なし'}
          {e.recurring && <span className="fxtag">自動</span>}
        </span>
        <span className={`meta${warn ? ' warn' : ''}`}>{e.itemCategoryIds.map((id) => cat.get(id)?.name ?? '?').join('・')}</span>
      </span>
      <span className="eright">
        <b className="num">{yen(e.amount)}</b>
        <span className="eicons">
          {payIcon ? (
            <span className="pay" role="img" aria-label={payLabel}>
              <Icon name={payIcon} size={13} />
            </span>
          ) : (
            <span className="paytext">{payLabel}</span>
          )}
          {ORIGIN_RULES[e.origin].byPerson && (
            <span className="who" role="img" aria-label={e.registeredBy}>
              {e.registeredBy.slice(0, 1)}
            </span>
          )}
          {m && mark.label !== null ? (
            <span className={`sti ${m.cls}`} role="img" aria-label={mark.label}>
              <Icon name={m.icon} size={13} />
            </span>
          ) : (
            <span className="sti" />
          )}
        </span>
      </span>
    </Link>
  )
}
