// ホームの口座の内訳の出し方(DOM を使わない)。正本: docs/設計/データと照合.md 表 AB
import type { Res } from '../../shared/contracts'

export type Account = NonNullable<Res<'GET /api/home'>['account']>

/** formula = 行の i ボタンに出す計算式(§4.17 を平易に)。入れた額そのままの行(口座残高・もしもの時のお金)は null = i ボタンを出さない(2026-11-28 ユーザー「計算式をだけ書いて、説明は不要 / 計算しない項目にも不要」) */
export type AccountRow = { label: string; amount: number; formula: string | null }

/** 表 AB の内訳の行(上から 口座残高・もしもの時のお金・結婚資金・固定費・今月の支出・振込予定・取り置き・残り予算。引く行は負の額)。0 のもしもの時のお金・振込予定は出さない */
export function accountRows(a: Account): AccountRow[] {
  return [
    { label: '口座残高', amount: a.balance.amount, formula: null },
    ...(a.emergency !== 0 ? [{ label: 'もしもの時のお金', amount: -a.emergency, formula: null }] : []),
    { label: '結婚資金', amount: -a.wedding, formula: '結婚資金 = 今月までの結婚資金の月の額の計 − 結婚資金から払った額' },
    { label: '固定費', amount: -a.fixed, formula: '固定費 = 残高を入れた日から 1 か月後までに出る固定費の計' },
    { label: '今月の支出', amount: -a.cardUnbilled, formula: '今月の支出 = まだ引き落とされていないカードの支出 − 特別費 − 結婚資金から払った額' },
    ...(a.receivable !== 0 ? [{ label: '振込予定', amount: a.receivable, formula: '振込予定 = 今月までの負担額(上乗せ・立て替えを含む)− 振り込んだ額' }] : []),
    { label: '取り置き', amount: -a.reserved, formula: '取り置き = 繰り越す商品カテゴリの、最初の月から今月までの予算の計 − 支出の計' },
    { label: '残り予算', amount: -a.budgetRest, formula: '残り予算 = 今月の変動費の予算 − 今月の変動費の支出(負なら 0)' },
  ]
}

/** 表 AB の AB3・AB4 の目立たせ: へそくりが負なら赤、結婚資金に足りなければその額の行 */
export function accountAlerts(a: Account): { hesokuriBad: boolean; shortage: number | null } {
  return { hesokuriBad: a.hesokuri < 0, shortage: a.weddingShortage > 0 ? a.weddingShortage : null }
}
