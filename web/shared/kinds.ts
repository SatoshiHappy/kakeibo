// 費目の種類ごとの扱い。正本: docs/設計/データと照合.md 表 M
// 種類で扱いが分かれる規則は、種類の名前(code)で分けずに、ここの扱いの印で分ける(種類を足すときはここに 1 行足す)。
// 画面(src/)と口(worker/)の両方が読む。依存を持たない。

export type KindCode = 'variable' | 'fixed' | 'extra'

export type KindRule = {
  /** 画面に出す名前 */
  label: string
  /** 毎月変わる支出に数える: ホームの合計・予算を持つ・円グラフ・推移の帯・浮いた額(表 G・表 H・表 P) */
  monthly: boolean
  /** ホームの「固定費」の 1 行と、一覧の絞り込み「固定費」に入れる(表 H の H1・§4.8) */
  fixedLine: boolean
  /** 推移の月の表の「臨時」の列に足す(表 G の G4) */
  extraColumn: boolean
  /** 費目ごとの総計の画面の並び(小さいほど上。§4.4) */
  totalsOrder: number
}

/** 並びは費目の画面で種類を選ぶ順 */
export const KIND_RULES: Record<KindCode, KindRule> = {
  variable: { label: '毎月変わる', monthly: true, fixedLine: false, extraColumn: false, totalsOrder: 2 },
  fixed: { label: '固定費', monthly: false, fixedLine: true, extraColumn: false, totalsOrder: 3 },
  extra: { label: '臨時', monthly: false, fixedLine: false, extraColumn: true, totalsOrder: 1 },
}

export const KIND_CODES = Object.keys(KIND_RULES) as KindCode[]

/** 種類の扱い。種類は categories.kind の外部キー(category_kinds)で KIND_CODES に限られる(口のテストで突き合わせる) */
export function kindRule(code: string): KindRule {
  const rule = KIND_RULES[code as KindCode]
  if (!rule) throw new Error(`unknown category kind: ${code}`)
  return rule
}

/** 印が立つ種類の code の一覧(SQL の `kind IN (SELECT value FROM json_each(?))` に JSON で渡す) */
export function kindsWith(flag: 'monthly' | 'fixedLine' | 'extraColumn'): KindCode[] {
  return KIND_CODES.filter((k) => KIND_RULES[k][flag])
}
