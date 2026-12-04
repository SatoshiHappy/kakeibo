// 商品カテゴリと月の予算(見本はモック 14 版の prefs)。上の月の切り替えで月を選び、その月から効く予算を直す(負担額の画面と同じ形)。正本: データと照合 §1.3・§1.4・§4.11
import { AddButton } from '../components/AddButton'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { CategoryName } from '../components/CategoryName'
import { InfoTip } from '../components/InfoTip'
import { MonthSwitch, Screen, TopBar } from '../components/Shell'
import { useMonthParam } from '../components/useMonthParam'
import { pathOf } from '../lib/api'
import { ItemCategorySheet } from '../components/ItemCategorySheet'
import { categoryErrorText, refetchAfterCategoryChange } from '../components/itemCategorySave'
import { useItemCategorySheet } from '../components/useItemCategorySheet'
import { EFFECTIVE_AHEAD, fromMonthText } from '../lib/effectiveFrom'
import { monthLabel, yen } from '../lib/format'
import { fetchedOf } from '../lib/editView'
import { api, useApiQuery } from '../lib/query'
import { DEFAULT_KIND } from '../../shared/kinds'
import { budgetColors, OTHER_COLOR } from '../lib/itemCategories'
import { budgetRows, budgetTotal, parseBudget, type PrefItemCategory, type PrefsResponse } from '../lib/prefs'

export function Prefs() {
  const nav = useMonthParam({ ahead: EFFECTIVE_AHEAD })
  const { month } = nav
  const path = pathOf('GET /api/prefs', { month })
  const q = useApiQuery('GET /api/prefs', { month })
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const sheet = useItemCategorySheet(q.data?.itemCategories, fetchedOf(q))

  // 入力欄を離れたら保存。押した時点で計を変え、失敗したら戻して知らせる(基盤 §2.3)
  const save = useMutation({
    // 続けて直しても、口へは直した順に 1 つずつ送る(前の額が後から書かれないように)
    scope: { id: 'budget' },
    // 月を移した後に届く失敗も、保存した月の cache を戻す(path は送った時の月で持つ)
    mutationFn: ({ id, amount, fromMonth }: { id: number; amount: number | null; fromMonth: string; path: string }) =>
      api.request('PUT /api/budgets', {}, { itemCategoryId: id, fromMonth, amount }),
    onMutate: async ({ id, amount, fromMonth, path }) => {
      setError(null)
      await qc.cancelQueries({ queryKey: [path] })
      const before = qc.getQueryData<PrefsResponse>([path])
      if (before) qc.setQueryData<PrefsResponse>([path], { ...before, itemCategories: before.itemCategories.map((c) => (c.id === id ? { ...c, budget: amount, budgetFrom: fromMonth } : c)) })
      return { before, path }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData([ctx.path], ctx.before)
      setError(categoryErrorText(e))
    },
    onSettled: refetchAfterCategoryChange,
  })

  const unreadableText = (name: string) => `${name}: 予算は 0 以上の数で入れてください(空なら予算なし)。`
  const onBlur = (c: PrefItemCategory, value: string) => {
    const amount = parseBudget(value)
    if (amount === undefined) return setError(unreadableText(c.name))
    if (amount !== c.budget) save.mutate({ id: c.id, amount, fromMonth: month, path })
  }

  // 読めない値が入力欄に残っていれば月を移らない(MonthSwitch)
  const budgetsRef = useRef<HTMLUListElement>(null)
  const onUnreadable = (input: HTMLInputElement) => {
    const c = q.data?.itemCategories.find((x) => `bud-${x.id}` === input.id)
    if (c) setError(unreadableText(c.name))
  }

  const live = q.data?.itemCategories.filter((c) => !c.retired) ?? []
  const total = budgetTotal(live)
  const rows = budgetRows(live)
  const colors = budgetColors(rows.map((c) => ({ itemCategoryId: c.id, kind: c.kind, budget: c.budget })))
  return (
    <Screen
      label="予算"
      tabs={false}
      top={
        <TopBar
          title="予算"
          left={{ to: '/settings', label: '設定に戻る' }}
          right={
            <InfoTip label="予算の説明">
              <p>入力欄を離れると保存します。入れた予算はこの月から効き、次に予算を変えた月の前まで続きます。前の月はそのままです。</p>
              <p>空にすると、この月から予算なしにします。</p>
            </InfoTip>
          }
        />
      }
    >
      <MonthSwitch nav={nav} fields={budgetsRef} readable={(v) => parseBudget(v) !== undefined} onUnreadable={onUnreadable} />
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {q.data ? (
        <section className="panel" aria-label={`${monthLabel(month)}の予算`}>
          <h2>
            <span>予算の計</span>
            <span className="num">{yen(total)}</span>
          </h2>
          <ul className="plain sgrid" ref={budgetsRef}>
            {rows.map((c) => (
                <li key={c.id} className="scard">
                  {/* 色はホームの行と同じ(予算のある順に --c1〜。予算の無いものは「ほか」の色)。名前を押すと、その商品カテゴリを直す小窓 */}
                  <button type="button" className="slabel" aria-label={`${c.name}を直す`} onClick={() => sheet.openEdit(c.id)}>
                    <CategoryName name={c.name} color={colors.get(c.id) ?? OTHER_COLOR} />
                    <span className="chev" aria-hidden="true">›</span>
                  </button>
                  <span className="yen">
                    <span aria-hidden="true">¥</span>
                    {/* key: 月を移したとき・保存の失敗で戻したとき・読み直したときに入力欄を今の額から作り直す */}
                    <input
                      key={`${c.id}:${month}:${c.budget}`}
                      id={`bud-${c.id}`}
                      aria-label={c.name}
                      inputMode="numeric"
                      defaultValue={c.budget === null ? '' : c.budget.toLocaleString('en-US')}
                      placeholder="なし"
                      onBlur={(e) => onBlur(c, e.currentTarget.value)}
                    />
                  </span>
                  {/* この月の予算がどの月から続いているか */}
                  <span className="sub">{fromMonthText(c.budgetFrom, month)}</span>
                </li>
            ))}
          </ul>
          <div className="cfoot">
            {/* 予算を持たない商品カテゴリ(固定費・特別費・へそくりから)は商品カテゴリの画面で直す(やめたものはどこにも出さない = データと照合 §4.11a) */}
            <Link className="textbtn" to="/item-categories">
              ほかの商品カテゴリ ›
            </Link>
            <AddButton what="商品カテゴリ" onClick={() => sheet.openAdd(DEFAULT_KIND)} />
          </div>
        </section>
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
      <ItemCategorySheet sheet={sheet} />
    </Screen>
  )
}
