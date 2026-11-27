// ホームの口座の内訳の出し方(DOM を使わない)。正本: docs/設計/データと照合.md 表 AB
import type { Res } from '../../shared/contracts'

export type Account = NonNullable<Res<'GET /api/home'>['account']>

export type AccountRow = { label: string; amount: number }

/** 表 AB の内訳の行(上から 口座残高・もしもの時のお金・結婚資金・固定費・今月の支出・振込予定・取り置き・残り予算。引く行は負の額)。0 のもしもの時のお金・振込予定は出さない */
export function accountRows(a: Account): AccountRow[] {
  return [
    { label: '口座残高', amount: a.balance.amount },
    ...(a.emergency !== 0 ? [{ label: 'もしもの時のお金', amount: -a.emergency }] : []),
    { label: '結婚資金', amount: -a.wedding },
    { label: '固定費', amount: -a.fixed },
    { label: '今月の支出', amount: -a.cardUnbilled },
    ...(a.receivable !== 0 ? [{ label: '振込予定', amount: a.receivable }] : []),
    { label: '取り置き', amount: -a.reserved },
    { label: '残り予算', amount: -a.budgetRest },
  ]
}

/** 表 AB の AB3・AB4 の目立たせ: へそくりが負なら赤、結婚資金に足りなければその額の行 */
export function accountAlerts(a: Account): { hesokuriBad: boolean; shortage: number | null } {
  return { hesokuriBad: a.hesokuri < 0, shortage: a.weddingShortage > 0 ? a.weddingShortage : null }
}
