// 区分ごとの扱い。正本: docs/設計/データと照合.md 表 M。区分 = 家計費の商品なら商品カテゴリの種類、ほかは負担(shared/burdens.ts・表 BD。作るのは worker/db/parts.ts の CLASS_SQL だけ)
// 種類で扱いが分かれる規則は、種類の名前(code)で分けずに、ここの扱いの印で分ける(種類を足すときはここに 1 行足す)。
// 画面(src/)と口(worker/)の両方が読む。依存を持たない。

export type KindCode = 'variable' | 'fixed' | 'extra' | 'savings' | 'wedding' | 'personal'

export type KindRule = {
  /** 画面に出す名前 */
  label: string
  /** 変動費に数える: ホームの合計・予算を持つ・推移の帯・へそくり(表 G・表 H・表 P) */
  monthly: boolean
  /** ホームの「固定費」の 1 行と、一覧の絞り込み「固定費」に入れる(表 H の H1・§4.8) */
  fixedLine: boolean
  /** 推移の月の表の「特別費」の列に足す(表 G の G4) */
  extraColumn: boolean
  /** へそくりの累計から引く(表 Z) */
  withdraw: boolean
  /** 次の振込に上乗せする(表 TX。負担の人が無ければその月の負担額の比、あればその人に全額) */
  topUp: boolean
  /** 商品カテゴリの種類に選べる(選べない種類は、その種類の商品カテゴリを直すときだけ選択肢に残る。表 M) */
  selectable: boolean
  /** 商品カテゴリごとの総計の画面の並び(小さいほど上。§4.4) */
  totalsOrder: number
}

/** 並びは商品カテゴリの画面で種類を選ぶ順(最初が新しい商品カテゴリの既定) */
export const KIND_RULES: Record<KindCode, KindRule> = {
  variable: { label: '変動費', monthly: true, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: true, totalsOrder: 2 },
  fixed: { label: '固定費', monthly: false, fixedLine: true, extraColumn: false, withdraw: false, topUp: false, selectable: true, totalsOrder: 3 },
  // 商品カテゴリの種類には選べない: 特別費は負担で選ぶ(2026-12-18 利用者「商品カテゴリに紐付けると例外が増える」→「移す」。表 BD)
  extra: { label: '特別費', monthly: false, fixedLine: false, extraColumn: true, withdraw: false, topUp: true, selectable: false, totalsOrder: 1 },
  // 結婚資金から払うことは無いので、選べなくし扱いの印も立てない(2026-11-28 ユーザー「結婚資金から支払うことはない」「なくす」。本番の商品カテゴリ「結婚」はやめた。code は参照の表に残る)
  wedding: { label: '結婚資金から', monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: false, totalsOrder: 5 },
  // 足さず、ほかの商品カテゴリをこの種類に変えない(2026-12-03 利用者回答「へそくりからの追加を外す」。へそくりから払った支出の印で、商品カテゴリ「へそくりから」1 つで足りる)
  savings: { label: 'へそくりから', monthly: false, fixedLine: false, extraColumn: false, withdraw: true, topUp: false, selectable: false, totalsOrder: 4 },
  // 自費(表 BD の BD4): 負担だけの区分で、商品カテゴリの種類には選べない(2026-12-18 利用者「家族のついでに自分のもの買ったとき用」)
  personal: { label: '自費', monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: true, selectable: false, totalsOrder: 6 },
}

export const KIND_CODES = Object.keys(KIND_RULES) as KindCode[]

/** 新しい商品カテゴリの種類の既定(表 M の並びの最初) */
export const DEFAULT_KIND: KindCode = 'variable'

/**
 * 表 M に無い code の扱い(M0): 印をどれも立てず、名前は code のまま。
 * 口では起きない(itemCategories.kind は外部キーで item_category_kinds に限られ、item_category_kinds と KIND_CODES の一致をテストで確かめる)。
 * 起きうるのは、新しい種類が出た後に端末に残った古い画面だけで、そのときは商品カテゴリの行・グラフに出さない(画面を止めない)。
 * 総計の画面には code の名前のまとまりで最後に出す(totalsOrder)。商品カテゴリの小窓はその code も選択肢に残し、種類を変えたときだけ種類を送るので、
 * 名前だけ直しても種類は変わらない(この形より前の画面は、選べない種類を最初の種類で送ってしまう)
 */
const unknownKind = (code: string): KindRule => ({ label: code, monthly: false, fixedLine: false, extraColumn: false, withdraw: false, topUp: false, selectable: false, totalsOrder: Number.MAX_SAFE_INTEGER })

/** 種類の扱い(表 M) */
export function kindRule(code: string): KindRule {
  return Object.hasOwn(KIND_RULES, code) ? KIND_RULES[code as KindCode] : unknownKind(code)
}

/** 印が立つ種類の code の一覧(SQL の `kind IN (SELECT value FROM json_each(?))` に JSON で渡す) */
export function kindsWith(flag: 'monthly' | 'fixedLine' | 'extraColumn' | 'withdraw' | 'topUp' | 'selectable'): KindCode[] {
  return KIND_CODES.filter((k) => KIND_RULES[k][flag])
}
