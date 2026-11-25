// 支払元の確かめと選択肢を、口(支出・繰り返し入力・確かめて保存の画面・外の AI の道具)で 1 つにする(表 PF)
import { assetForPaidFrom, wallets } from '../db/assets'
import { methodForPaidFrom, selectableMethods } from '../db/payment_methods'
import { first, run } from '../db/run'
import { judgePaidFrom, paidFromOptions, type PaidFrom } from '../domain/paidFrom'

/** 表 PF。書けるならカードの明細と矛盾しないか、断るなら null */
export async function checkPaidFrom(db: D1Database, input: PaidFrom, current: PaidFrom | null) {
  const [method, asset] = await Promise.all([
    first(db, methodForPaidFrom(input.paymentMethod)),
    input.fromAssetId === null ? Promise.resolve(null) : first(db, assetForPaidFrom(input.fromAssetId)),
  ])
  return judgePaidFrom(input, method, asset, current)
}

/** 選択肢(並び = 表 PF の脚注)と、名前を引くための人の財布の一覧 */
export async function paidFromChoices(db: D1Database, me: number) {
  const [methods, walletRows] = await run(db, selectableMethods(), wallets())
  return { paidFrom: paidFromOptions(methods, walletRows, me), wallets: walletRows.map((w) => ({ id: w.id, name: w.name })) }
}
