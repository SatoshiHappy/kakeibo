// 明細データから作った支出の商品カテゴリと負担だけ直す画面(データと照合の表 V の V7・表 VR の VR7〜VR12・表 BD)の表示の計算。
// 選んだ値は保存の応答を待たずに出し(基盤 §2.3)、送っている途中の値を口の値に重ねる
import type { BurdenCode } from '../../shared/burdens'

/** 商品 1 つの選んだ値(商品カテゴリと負担。PATCH は組で送る) */
export type ItemChoice = { itemCategoryId: number; burden: BurdenCode; burdenUserId: number | null }

/** 送っている途中の 1 つの直し(seq = 選んだ順) */
export type PendingCategory = { seq: number; index: number; choice: ItemChoice }

/** 出す値: 口の値(商品の順)に、送っている途中の値を重ねる(同じ商品を続けて選んだら後に選んだ値) */
export function shownCategories(server: readonly ItemChoice[], pending: readonly PendingCategory[]): ItemChoice[] {
  const latest = new Map<number, PendingCategory>()
  for (const p of pending) {
    const cur = latest.get(p.index)
    if (!cur || p.seq > cur.seq) latest.set(p.index, p)
  }
  return server.map((v, i) => latest.get(i)?.choice ?? v)
}
