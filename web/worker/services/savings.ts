// 予算残の積み上げを読む(推移 §4.1・§4.13 の口が使う。ホームのへそくりは口座の内訳 = services/account.ts)。計算は domain/savings.ts
import { kindsWith } from '../../shared/kinds'
import { monthlyBudgetTotals, monthlySumsOfKinds } from '../db/reads/savings'
import { run, type Db } from '../db/run'
import { savingsMonths } from '../domain/savings'

/** 変動費の商品カテゴリの予算の行と、今月の終わりまでの月ごとの変動費・へそくりから引く支出を並べて読む */
export async function readSavingsMonths(db: Db, thisMonth: string) {
  // 変動費の種類・へそくりから引く種類(表 M)
  const monthly = kindsWith('monthly')
  const withdraw = kindsWith('withdraw')
  const [totals, sums] = await run(
    db,
    monthlyBudgetTotals(monthly, thisMonth),
    // P5・Z3: 先の月の支出は起きない(口が断る)が、読む範囲も今月の終わりまでにする
    monthlySumsOfKinds([...monthly, ...withdraw], thisMonth),
  )
  const byMonth = (kinds: string[]) => {
    const m = new Map<string, number>()
    for (const r of sums) if (kinds.includes(r.kind)) m.set(r.month, (m.get(r.month) ?? 0) + r.amount)
    return m
  }
  return savingsMonths(totals[0]?.month ?? null, new Map(totals.map((t) => [t.month, t.budget])), byMonth(monthly), byMonth(withdraw), thisMonth)
}
