// 負担と自費の人の組の確かめ(表 BD)。支出の商品(routes/expenses.ts)と固定費入力(routes/recurring.ts)が使う
import { burdenPairOk, type BurdenCode } from '../../shared/burdens'
import { members } from '../db/users'
import type { Tx } from '../db/run'

/** どれも表 BD の組で、自費の人が世帯の利用者なら true */
export function validBurdens(t: Tx, rows: readonly { burden: BurdenCode; burdenUserId: number | null }[]) {
  const people = new Set(t.all(members()).map((p) => p.id))
  return rows.every((r) => burdenPairOk(r.burden, r.burdenUserId) && (r.burdenUserId === null || people.has(r.burdenUserId)))
}
