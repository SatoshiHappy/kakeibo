// 振込の画面の人ごとの行(表 TR・表 TX)を読む。振込の口(routes/contributions.ts)と残高を入れる口(routes/account.ts。口座の内訳の振込予定)が使う
import { contributionAmounts } from '../db/contribution_amounts'
import { contributionPayments } from '../db/contribution_payments'
import { advances, extras } from '../db/reads/contributions'
import type { Tx } from '../db/run'
import { members } from '../db/users'
import { contributionAt } from '../../shared/contributions'
import { extrasTotalOf, extraShares, personalTotalOf, nextContribution, nextMonth, pendingExtraShares, recordedContributions } from '../domain/contributions'
import { kindsWith } from '../../shared/kinds'

/** 全部の人の表 TR の行(m)と、記録に書くその人の上乗せの和(totals = 上乗せ全体と自費)・まだ振り込まれていない上乗せ(pendingExtras。表 AB)。後の 2 つは応答に出さない */
export function contributionsView(t: Tx) {
  const [people, payments, advanceRows, amountRows, extraRows] = t.run(members(), contributionPayments(), advances(), contributionAmounts(), extras(kindsWith('topUp')))
  const amountsOf = (userId: number) => amountRows.filter((r) => r.user_id === userId).map((r) => ({ fromMonth: r.from_month, amount: r.amount }))
  // 表 TX: 上乗せを、その月に効く負担額の比で人ごとに分ける(誰が払ったかによらない。自費はその人だけ)
  const shares = extraShares(
    extraRows.map((x) => ({ expenseId: x.id, occurredOn: x.occurred_on, storeName: x.store_name, burdenUserId: x.burden_user_id, amount: x.amount, updatedAt: x.updated_at, createdAt: x.created_at })),
    people.map((p) => ({ userId: p.id, amounts: amountsOf(p.id) })),
  )
  return people.map((p) => {
    const amounts = amountsOf(p.id)
    const myExtras = shares.get(p.id) ?? []
    const mine = payments
      .filter((r) => r.user_id === p.id)
      .map((r) => ({ month: r.month, due: r.due, paid: r.paid, advancesTotal: r.advances_total, extrasTotal: r.extras_total, personalTotal: r.personal_total, createdAt: r.created_at }))
    const myAdvances = advanceRows
      .filter((a) => a.owner_id === p.id)
      .map((a) => ({ expenseId: a.id, occurredOn: a.occurred_on, storeName: a.store_name, amount: a.amount, updatedAt: a.updated_at }))
    // 表 TR の負担額 = 次の月に効く負担額(§1.20)。次の月が無ければ TR1
    const month = nextMonth(mine, amounts)
    const contribution = month === null ? null : contributionAt(amounts, month)
    const m = {
      userId: p.id,
      name: p.display_name,
      contribution,
      amounts,
      next: month === null || contribution === null ? null : nextContribution(month, contribution, mine, myAdvances, myExtras),
      payments: recordedContributions(mine, myAdvances, myExtras),
    }
    return { m, totals: { extrasTotal: extrasTotalOf(myExtras), personalTotal: personalTotalOf(myExtras) }, pendingExtras: m.next === null ? [] : pendingExtraShares(mine, myExtras) }
  })
}

