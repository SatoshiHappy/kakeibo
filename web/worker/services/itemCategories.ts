// 商品カテゴリごとの額と予算(§4.2・§4.4)を読む。集計の API(routes/master.ts)とホームの API(routes/home.ts)が使う
import { itemCategoryAmountRows } from '../db/reads/master'
import { all, type Db } from '../db/run'

/**
 * 商品カテゴリごとの額(§4.2・§4.4)。期間は [start, start の months か月後)、range が null なら通算。budgetMonth を渡せばその月に効く予算も付ける。
 * やめた商品カテゴリは額が 0 でないか、budgetMonth に効く予算があるときだけ返す。種類で合計を分けるのは画面(表 G・表 H)。
 */
export async function itemCategoryAmounts(db: Db, range: { start: string; months: 1 | 12 } | null, budgetMonth: string | null) {
  const results = await all(db, itemCategoryAmountRows(range, budgetMonth))
  // やめた商品カテゴリは、額が 0 でないか、その月に効く予算があるときだけ返す(やめる前の月の予算の計を変えない。§4.2)
  return results
    .filter((r) => r.retired === 0 || r.amount !== 0 || r.budget !== null)
    .map((r) => ({ itemCategoryId: r.itemCategoryId, name: r.name, kind: r.kind, amount: r.amount, ...(budgetMonth ? { budget: r.budget } : {}) }))
}
