// 支払元の選択肢を画面で扱う計算(DOM を使わない)。正本: データと照合 表 PF
export type PaidFrom = { paymentMethod: string; fromAssetId: number | null }
export type PaidFromOption = PaidFrom & { label: string }

/** <select> の値(決済方法と出る資産の組を 1 つの文字にする) */
export const encodePaidFrom = (p: PaidFrom) => `${p.paymentMethod}:${p.fromAssetId ?? ''}`
export function decodePaidFrom(value: string): PaidFrom {
  const i = value.lastIndexOf(':')
  const asset = value.slice(i + 1)
  return { paymentMethod: value.slice(0, i), fromAssetId: asset === '' ? null : Number(asset) }
}

/** 組の名前: 人の財布なら財布の名前、ほかは決済方法の名前(無ければコード) */
export function paidFromLabel(p: PaidFrom, methods: { code: string; label: string }[], wallets: { id: number; name: string }[]) {
  if (p.fromAssetId !== null) return wallets.find((w) => w.id === p.fromAssetId)?.name ?? ''
  return methods.find((m) => m.code === p.paymentMethod)?.label ?? p.paymentMethod
}

/** 選択肢(表 PF の脚注): 今の組が選択肢に無ければ(過去の決済方法など)先頭に足す。今の組が空(未選択)なら足さない */
export function optionsWithCurrent(
  options: PaidFromOption[],
  current: PaidFrom,
  methods: { code: string; label: string }[],
  wallets: { id: number; name: string }[],
): PaidFromOption[] {
  if (current.paymentMethod === '' || options.some((o) => encodePaidFrom(o) === encodePaidFrom(current))) return options
  return [{ ...current, label: paidFromLabel(current, methods, wallets) }, ...options]
}

/** 新しい入力の初めの値 = 選択肢の先頭(楽天カード。表 PF の脚注)。選択肢が無ければ未選択 */
export const defaultPaidFrom = (options: PaidFromOption[]): PaidFrom =>
  options[0] ? { paymentMethod: options[0].paymentMethod, fromAssetId: options[0].fromAssetId } : { paymentMethod: '', fromAssetId: null }
