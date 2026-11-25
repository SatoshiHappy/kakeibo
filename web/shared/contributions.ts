// 負担額の履歴の規則(データと照合 §1.20)。口(次に振り込む額・記録の due)と画面(負担額の画面の月ごとの額)の両方が読む。依存を持たない計算だけ

/** 負担額の履歴の 1 行(fromMonth から効く。amount = null は「この月から対象でない」) */
export type ContributionAmount = { fromMonth: string; amount: number | null }

/** 月 month に効く行 = fromMonth が month 以前で最も新しい行(無ければ null) */
export function effectiveAmountRow<T extends ContributionAmount>(amounts: T[], month: string): T | null {
  let hit: T | null = null
  for (const a of amounts) if (a.fromMonth <= month && (hit === null || a.fromMonth > hit.fromMonth)) hit = a
  return hit
}

/** 月 month に効く負担額(行が無い・なしなら null) */
export const contributionAt = (amounts: ContributionAmount[], month: string): number | null => effectiveAmountRow(amounts, month)?.amount ?? null
