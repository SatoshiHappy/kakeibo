// ホームの口座の内訳の出し方(DOM を使わない)。正本: docs/設計/データと照合.md 表 AB
import type { Res } from '../../shared/contracts'

export type Account = NonNullable<Res<'GET /api/home'>['account']>

/** note = 行の i ボタンの説明(§4.17 の言葉を平易に) */
export type AccountRow = { label: string; amount: number; note: string }

/** 表 AB の内訳の行(上から 口座残高・もしもの時のお金・結婚資金・固定費・今月の支出・振込予定・取り置き・残り予算。引く行は負の額)。0 のもしもの時のお金・振込予定は出さない */
export function accountRows(a: Account): AccountRow[] {
  return [
    { label: '口座残高', amount: a.balance.amount, note: '入れた家計の口座の残高' },
    ...(a.emergency !== 0 ? [{ label: 'もしもの時のお金', amount: -a.emergency, note: '負担額の画面で決めた、口座に置いておく額' }] : []),
    { label: '結婚資金', amount: -a.wedding, note: '負担額の画面の結婚資金の月の額を今月まで足し、結婚資金から払った分を引いた額' },
    { label: '固定費', amount: -a.fixed, note: '残高を入れた日から 1 か月の間に出る固定費(家賃など)' },
    { label: '今月の支出', amount: -a.cardUnbilled, note: 'カードで払い、まだ引き落とされていない額(特別費を除く)' },
    ...(a.receivable !== 0 ? [{ label: '振込予定', amount: a.receivable, note: 'まだ口座に振り込まれていない負担額' }] : []),
    { label: '取り置き', amount: -a.reserved, note: '繰り越す商品カテゴリの予算の残り' },
    { label: '残り予算', amount: -a.budgetRest, note: '今月の変動費の予算の残り' },
  ]
}

/** 表 AB の AB3・AB4 の目立たせ: へそくりが負なら赤、結婚資金に足りなければその額の行 */
export function accountAlerts(a: Account): { hesokuriBad: boolean; shortage: number | null } {
  return { hesokuriBad: a.hesokuri < 0, shortage: a.weddingShortage > 0 ? a.weddingShortage : null }
}
