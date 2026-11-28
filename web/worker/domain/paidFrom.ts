// 支払元(決済方法と出る資産の組)の判定と選択肢。正本: docs/設計/データと照合.md 表 PF
// 計算だけ(D1 を読まない)。口が読んだ行を渡す

export const WALLET = 'wallet'

export type PaidFrom = { paymentMethod: string; fromAssetId: number | null }
export type PaidFromMethod = { code: string; card_compatible: number; selectable: number }
export type PaidFromAsset = { id: number; kind: string; owner_id: number | null; retired_at: string | null }
export type PaidFromOption = PaidFrom & { label: string }

const samePair = (a: PaidFrom, b: PaidFrom) => a.paymentMethod === b.paymentMethod && a.fromAssetId === b.fromAssetId

/** 人の財布として選べる資産か(種類が財布・名義あり・やめていない) */
const usableWallet = (a: PaidFromAsset | null): a is PaidFromAsset => a !== null && a.kind === WALLET && a.owner_id !== null && a.retired_at === null

/**
 * 表 PF。書けるならカードの明細と矛盾しないか(突き合わせの候補の条件)を返し、断るなら null(口は 400 invalid_payment_method)。
 * method = 体の決済方法の行(無いコードなら null)、asset = 体の fromAssetId の行(null か無い資産なら null)、current = 直す行が今持つ組(作るときは null)
 */
export function judgePaidFrom(input: PaidFrom, method: PaidFromMethod | null, asset: PaidFromAsset | null, current: PaidFrom | null): { cardCompatible: boolean } | null {
  if (method === null) return null // 6(今の組は FK で必ずある決済方法なので、無いコードは今の組にならない)
  const ok = { cardCompatible: method.card_compatible === 1 }
  if (current !== null && samePair(input, current)) return ok // 5 の今の組(優先)
  if (method.selectable !== 1) return null // 5
  if (method.code === WALLET) return usableWallet(asset) && asset.id === input.fromAssetId ? ok : null // 3・4
  return input.fromAssetId === null ? ok : null // 1・2
}

/**
 * 支払元の選択肢(表 PF の脚注): 選べる決済方法を並びの順に、財布はやめていない人の財布ごとに開く(ログインした人の財布を先に、ほかは名義の id の順)
 */
export function paidFromOptions(
  methods: { code: string; label: string }[],
  wallets: { id: number; name: string; owner_id: number; retired_at: string | null }[],
  me: number,
): PaidFromOption[] {
  const active = wallets.filter((w) => w.retired_at === null)
  const ordered = [...active.filter((w) => w.owner_id === me), ...active.filter((w) => w.owner_id !== me).sort((a, b) => a.owner_id - b.owner_id)]
  return methods.flatMap((m): PaidFromOption[] =>
    m.code === WALLET ? ordered.map((w) => ({ paymentMethod: WALLET, fromAssetId: w.id, label: w.name })) : [{ paymentMethod: m.code, fromAssetId: null, label: m.label }],
  )
}
