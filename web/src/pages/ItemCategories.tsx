// 商品カテゴリの画面(設定から)。すべての商品カテゴリを種類ごとの箱に並べ、行を押すとその商品カテゴリを直す小窓を開く。正本: データと照合 §1.3・§4.11
// 並びを変える機能は持たない(2026-12-03 利用者「今のところ並びを変える予定は無くなったので機能を削除してもいい」。箱の中は口の並びのまま)
import { AddButton } from '../components/AddButton'
import { CategoryName } from '../components/CategoryName'
import { InfoTip } from '../components/InfoTip'
import { ItemCategorySheet } from '../components/ItemCategorySheet'
import { useItemCategorySheet } from '../components/useItemCategorySheet'
import { Screen, TopBar } from '../components/Shell'
import { currentMonth } from '../lib/format'
import { fetchedOf } from '../lib/editView'
import { budgetColors, OTHER_COLOR } from '../lib/itemCategories'
import { budgetRows, categoryGroups, categoryMeta } from '../lib/prefs'
import { useApiQuery } from '../lib/query'

export function ItemCategories() {
  // 予算の画面と同じ口(今月)。商品カテゴリの名前・種類・繰り越すを読む(やめたものは出さない)
  const q = useApiQuery('GET /api/prefs', { month: currentMonth() })
  const sheet = useItemCategorySheet(q.data?.itemCategories, fetchedOf(q))
  // 点の色はホーム・推移・予算の画面と同じ(予算のある変動費に並び順で --c1〜。ほかは「ほか」の色)
  const colors = budgetColors(budgetRows(q.data?.itemCategories ?? []).map((c) => ({ itemCategoryId: c.id, kind: c.kind, budget: c.budget })))
  return (
    <Screen
      label="商品カテゴリ"
      tabs={false}
      top={
        <TopBar
          title="商品カテゴリ"
          left={{ to: '/settings', label: '設定に戻る' }}
          right={
            <InfoTip label="商品カテゴリの説明">
              <p>行を押すと、名前と種類を直せます。</p>
              <p>変動費の予算は、設定の「予算」で入れます。</p>
            </InfoTip>
          }
        />
      }
    >
      {q.data ? (
        categoryGroups(q.data.itemCategories).map((g) => (
          <section key={g.kind} className="panel" aria-label={g.label}>
            <h2>
              <span>{g.label}</span>
              <span className="faint">{g.rows.length} 個</span>
            </h2>
            {g.rows.length === 0 && <p className="note pad top">まだありません。</p>}
            {g.rows.map((c) => {
              const meta = categoryMeta(c)
              const metaId = `cat-meta-${c.id}`
              // 行は一覧の行(.erow)と同じ形: [色の点][名前・下に予算や繰り越す][›]。
              // 名前は aria-label、下の字は aria-describedby で読ませる(aria-label が中の字を上書きして予算が読まれなくなるため = 手引き accessibility)
              return (
                <button key={c.id} type="button" className="erow" aria-label={`${c.name}を直す`} aria-describedby={meta ? metaId : undefined} onClick={() => sheet.openEdit(c.id)}>
                  <span className="emain catgrid">
                    <CategoryName name={c.name} color={colors.get(c.id) ?? OTHER_COLOR} />
                    {meta && (
                      <span className="meta" id={metaId}>
                        {meta}
                      </span>
                    )}
                  </span>
                  <span className="sub" aria-hidden="true">
                    ›
                  </span>
                </button>
              )
            })}
            {g.addable && (
              <div className="cfoot">
                <AddButton what={`${g.label}の商品カテゴリ`} onClick={() => sheet.openAdd(g.kind)} />
              </div>
            )}
          </section>
        ))
      ) : (
        <p className="note">{q.isError ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}</p>
      )}
      <ItemCategorySheet sheet={sheet} />
    </Screen>
  )
}
