// 商品カテゴリと予算を保存した後の読み直しと、口が断る誤りの文(予算の画面と商品カテゴリの小窓で同じ)
import { ApiError, BAR_ERROR_TEXT, pathOf, shownInBar } from '../lib/api'
import { refetchAfterSave } from '../lib/query'

/** 予算・商品カテゴリが変わると古くなる画面(ホーム・推移・総計・一覧・確かめて保存・予算・商品カテゴリ) */
export const refetchAfterCategoryChange = () =>
  refetchAfterSave({
    predicate: (q) => {
      const k = String(q.queryKey[0])
      return (
        k.startsWith(pathOf('GET /api/prefs')) ||
        k.startsWith(pathOf('GET /api/home')) ||
        k.startsWith(pathOf('GET /api/summary')) ||
        k.startsWith(pathOf('GET /api/expenses')) ||
        k.startsWith(pathOf('GET /api/expense-form'))
      )
    },
  })

/** 商品カテゴリと予算の口が断る誤りの文 */
export function categoryErrorText(e: unknown) {
  if (shownInBar(e)) return BAR_ERROR_TEXT
  if (!(e instanceof ApiError) || e.status === null) return '通信できませんでした。通信のある所でもう一度入れてください。'
  if (e.code === 'duplicate_name') return '同じ名前の商品カテゴリがあります。'
  if (e.code === 'system_category') return 'この商品カテゴリはやめられません(未分類か、自動の規則が使っています)。'
  if (e.code === 'budget_not_variable') return 'この商品カテゴリは予算を持たない種類になったので、予算を入れられません。読み直してください。'
  if (e.code === 'retired_item_category') return 'この商品カテゴリはやめているので、予算を入れられません。読み直しました。'
  if (e.code === 'changed') return '商品カテゴリが開いた後に変わりました(やめた・種類を変えたなど)。読み直したので、確かめてください。'
  if (e.code === 'used_by_recurring') return '固定費入力がこの商品カテゴリを使っています。先に設定の「固定費入力」で止めるか、商品カテゴリを変えてください。'
  return '保存できませんでした。もう一度入れてください。'
}
