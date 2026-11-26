// ホームの口座の内訳の出し方(DOM を使わない)。正本: docs/設計/データと照合.md 表 AB
import type { Res } from '../../shared/contracts'

export type Account = NonNullable<Res<'GET /api/home'>['account']>

export type AccountRow = { label: string; amount: number; sub?: string }

/** 表 AB の内訳の行(上から: 使える家計のお金の元 → 使える家計のお金 → 除く分)。0 の「これから入る振込」は出さない */
export function accountRows(a: Account): { sources: AccountRow[]; available: number; reserves: AccountRow[] } {
  const sources: AccountRow[] = [
    { label: '家計の口座', amount: a.bankNow },
    { label: 'カードの引き落とし待ち', amount: -a.cardUnbilled },
    ...(a.receivable !== 0 ? [{ label: 'これから入る振込', amount: a.receivable }] : []),
  ]
  const reserves: AccountRow[] = [
    { label: '結婚資金', amount: -a.wedding },
    { label: '取り置き', amount: -a.reserved },
    { label: '今月の分', amount: -a.thisMonth },
  ]
  return { sources, available: a.available, reserves }
}

/** 表 AB の AB3・AB4 の目立たせ: へそくりが負なら赤、結婚資金に足りなければその額の行 */
export function accountAlerts(a: Account): { hesokuriBad: boolean; shortage: number | null } {
  return { hesokuriBad: a.hesokuri < 0, shortage: a.weddingShortage > 0 ? a.weddingShortage : null }
}
