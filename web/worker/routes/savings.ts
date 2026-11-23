// 浮いた額を読む(ホーム §4.13・推移 §4.1 の両方の口が使う)。計算は domain/savings.ts
import { kindsWith } from '../../shared/kinds'
import { firstBudgetMonth, monthlyBudgetTotals, monthlySumsOfKinds } from '../db/reads/savings'
import { run } from '../db/run'
import { savingsMonths } from '../domain/savings'

/** 毎月変わる費目の予算の行と、今月の終わりまでの月ごとの毎月変わる支出・貯蓄から引く支出を並べて読む */
export async function readSavingsMonths(db: D1Database, thisMonth: string) {
  // 毎月変わる支出の種類・貯蓄から引く種類(表 M)
  const monthly = kindsWith('monthly')
  const withdraw = kindsWith('withdraw')
  const [first, totals, sums] = await run(
    db,
    firstBudgetMonth(monthly),
    monthlyBudgetTotals(monthly, thisMonth),
    // P5・Z3: 先の月の支出は起きない(口が断る)が、読む範囲も今月の終わりまでにする
    monthlySumsOfKinds([...monthly, ...withdraw], thisMonth),
  )
  const byMonth = (kinds: string[]) => {
    const m = new Map<string, number>()
    for (const r of sums) if (kinds.includes(r.kind)) m.set(r.month, (m.get(r.month) ?? 0) + r.amount)
    return m
  }
  return savingsMonths(first[0]?.month ?? null, new Map(totals.map((t) => [t.month, t.budget])), byMonth(monthly), byMonth(withdraw), thisMonth)
}
