// 浮いた額を読む(ホーム §4.13・推移 §4.1 の両方の口が使う)。計算は domain/savings.ts
import { kindsWith } from '../../shared/kinds'
import { savingsMonths, type BudgetRow } from '../domain/savings'

/** 毎月変わる費目の予算の行と、今月の終わりまでの月ごとの毎月変わる支出・貯蓄から引く支出を並べて読む */
export async function readSavingsMonths(db: D1Database, thisMonth: string) {
  // 毎月変わる支出の種類・貯蓄から引く種類(表 M)
  const monthly = kindsWith('monthly')
  const withdraw = kindsWith('withdraw')
  const [{ results: budgets }, { results: sums }] = await Promise.all([
    db
      .prepare('SELECT b.category_id AS categoryId, b.from_month AS fromMonth, b.amount FROM budgets b JOIN categories c ON c.id = b.category_id WHERE c.kind IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(monthly))
      .all<BudgetRow>(),
    // P5・Z3: 先の月の支出は起きない(口が断る)が、読む範囲も今月の終わりまでにする
    db
      .prepare(
        `SELECT substr(e.spent_on, 1, 7) AS month, c.kind, SUM(i.amount) AS amount
         FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories c ON c.id = i.category_id
         WHERE c.kind IN (SELECT value FROM json_each(?)) AND e.spent_on < date(?, '+1 month')
         GROUP BY month, c.kind`,
      )
      .bind(JSON.stringify([...monthly, ...withdraw]), `${thisMonth}-01`)
      .all<{ month: string; kind: string; amount: number }>(),
  ])
  const byMonth = (kinds: string[]) => {
    const m = new Map<string, number>()
    for (const r of sums) if (kinds.includes(r.kind)) m.set(r.month, (m.get(r.month) ?? 0) + r.amount)
    return m
  }
  return savingsMonths(budgets, byMonth(monthly), byMonth(withdraw), thisMonth)
}
