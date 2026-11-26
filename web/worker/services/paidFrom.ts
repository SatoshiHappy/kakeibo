// 支払元の確かめと選択肢を、口(支出・繰り返し入力・確かめて保存の画面・外の AI の道具)で 1 つにする(表 PF)。
// 読む文は呼ぶ口の batch に入れて渡す(D1 を呼ぶ回数を増やさない)
import { assetForPaidFrom, wallets } from '../db/assets'
import { methodForPaidFrom, selectableMethods } from '../db/payment_methods'
import type { RowOf } from '../db/run'
import { judgePaidFrom, paidFromOptions, type PaidFrom } from '../domain/paidFrom'

/** 表 PF の判定に読む文(呼ぶ口の batch に入れる) */
export const paidFromCheckReads = (input: PaidFrom) => [methodForPaidFrom(input.paymentMethod), assetForPaidFrom(input.fromAssetId ?? 0)] as const

/** 表 PF。paidFromCheckReads の結果から、書けるならカードの明細と矛盾しないか、断るなら null */
export function checkPaidFrom(
  input: PaidFrom,
  [method, asset]: readonly [RowOf<typeof methodForPaidFrom>[], RowOf<typeof assetForPaidFrom>[]],
  current: PaidFrom | null,
) {
  return judgePaidFrom(input, method[0] ?? null, input.fromAssetId === null ? null : (asset[0] ?? null), current)
}

/** 選択肢に読む文(呼ぶ口の batch に入れる) */
export const paidFromReads = () => [selectableMethods(), wallets()] as const

/** 選択肢(並び = 表 PF の脚注)と、名前を引くための人の財布の一覧 */
export function paidFromChoices(methods: RowOf<typeof selectableMethods>[], walletRows: RowOf<typeof wallets>[], me: number) {
  return { paidFrom: paidFromOptions(methods, walletRows, me), wallets: walletRows.map((w) => ({ id: w.id, name: w.name })) }
}
