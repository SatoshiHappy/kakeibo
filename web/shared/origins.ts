// 入出金の出所ごとの扱い。正本: docs/設計/データと照合.md §1.5(参照の表 entry_origins)・基盤 §8.1
// 出所で扱いが分かれる規則は、出所の名前(code)で分けずに、ここの扱いの印で分ける(出所を足すときはここに 1 行足す)。
// 画面(src/)と口(worker/)の両方が読む。依存を持たない。DB の CHECK と部分の一意の索引は出所の値そのものを書く(DB の規則)

export const ORIGIN_CODES = ['person', 'statement_purchase', 'statement_fee'] as const
export type OriginCode = (typeof ORIGIN_CODES)[number]

export type OriginRule = {
  /** 人が入れた入出金: 登録者を持ち、人が直す・消す・突き合わせの相手になる。画面は登録者と、レシート・手入力・自動の印を出す */
  byPerson: boolean
  /** 明細データ 1 つの代わりにアプリが作った入出金(未登録の支出): その明細データは自由な明細データとして突き合わせに掛け、人の入出金にまとめたら消す */
  standsForRow: boolean
}

export const ORIGIN_RULES: Record<OriginCode, OriginRule> = {
  person: { byPerson: true, standsForRow: false },
  statement_purchase: { byPerson: false, standsForRow: true },
  statement_fee: { byPerson: false, standsForRow: false },
}

/** 出所 origin(紐づけていない明細データの出所の写しは null)に印 flag が立つか */
export const originHas = (origin: OriginCode | null, flag: keyof OriginRule) => origin !== null && ORIGIN_RULES[origin][flag]

/** 印 flag が立つ出所(並びは ORIGIN_CODES の順) */
export const originsWith = (flag: keyof OriginRule): OriginCode[] => ORIGIN_CODES.filter((o) => ORIGIN_RULES[o][flag])
