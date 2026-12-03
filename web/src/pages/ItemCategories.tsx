// 商品カテゴリの画面(設定から)。すべての商品カテゴリを種類ごとの箱に並べ、行を押すとその商品カテゴリを直す小窓を開く。正本: データと照合 §1.3・§4.11
// 並びを変える機能は持たない(2026-12-03 利用者「今のところ並びを変える予定は無くなったので機能を削除してもいい」。箱の中は口の並びのまま)
import { AddButton } from '../components/AddButton'
import { InfoTip } from '../components/InfoTip'
import { ItemCategorySheet } from '../components/ItemCategorySheet'
import { useItemCategorySheet } from '../components/useItemCategorySheet'
import { Screen, TopBar } from '../components/Shell'
import { currentMonth } from '../lib/format'
import { fetchedOf } from '../lib/editView'
import { categoryGroups } from '../lib/prefs'
import { useApiQuery } from '../lib/query'

export function ItemCategories() {
  // 予算の画面と同じ口(今月)。商品カテゴリの名前・種類・繰り越すを読む(やめたものは出さない)
  const q = useApiQuery('GET /api/prefs', { month: currentMonth() })
  const sheet = useItemCategorySheet(q.data?.itemCategories, fetchedOf(q))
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
            </h2>
            {g.rows.length === 0 && <p className="note pad top">まだありません。</p>}
            {g.rows.map((c) => (
              <button key={c.id} type="button" className="lrow" aria-label={`${c.name}を直す`} onClick={() => sheet.openEdit(c.id)}>
                <span>{c.name}</span>
                <span className="sub">
                  {c.carriesOver ? '繰り越す ' : ''}›
                </span>
              </button>
            ))}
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
