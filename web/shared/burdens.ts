// 商品の負担(誰のお金から出すか)ごとの扱い。正本: docs/設計/データと照合.md 表 BD
// 負担で扱いが分かれる規則は、負担の名前(code)で分けずに、ここの印で分ける(負担を足すときはここに 1 行足し、移行で items.burden の CHECK を直す)。
// 集計・振込・へそくりが分ける値は負担そのものでなく区分(家計費なら商品カテゴリの種類、それ以外は負担の code = 表 M)。区分を作るのは worker/db/parts.ts の CLASS_SQL だけ。
// 画面(src/)と口(worker/)の両方が読む。依存を持たない。DB の CHECK は負担の値そのものを書く(DB の規則)

/** 並びは表 BD の行の順(手数料の支出が負担を引き継ぐときの同じ額の順) */
export const BURDEN_CODES = ['household', 'extra', 'savings', 'personal'] as const
export type BurdenCode = (typeof BURDEN_CODES)[number]

export type BurdenRule = {
  /** 画面の名前(perPerson なら「{呼び名}」の後に付ける) */
  label: string
  /** 商品の区分を商品カテゴリの種類にする(家計費。ほかは区分 = 負担の code) */
  byCategoryKind: boolean
  /** 世帯の利用者を 1 人持つ(自費。DB の CHECK と同じ) */
  perPerson: boolean
  /** 画面の選択肢の並び(小さいほど上。perPerson は利用者の id の順に展開する) */
  order: number
}

export const BURDEN_RULES: Record<BurdenCode, BurdenRule> = {
  household: { label: '家計費', byCategoryKind: true, perPerson: false, order: 1 },
  extra: { label: '特別費', byCategoryKind: false, perPerson: false, order: 4 },
  savings: { label: 'へそくりから', byCategoryKind: false, perPerson: false, order: 3 },
  personal: { label: '自費', byCategoryKind: false, perPerson: true, order: 2 },
}

/** 入力で負担を省いたときの値(表 BD。人が入れる商品・AI の読み取り・明細の支出・固定費入力の初めの値) */
export const DEFAULT_BURDEN: BurdenCode = 'household'

/** 区分を商品カテゴリの種類にする負担(SQL の CLASS_SQL に JSON で渡す) */
export const burdensByCategoryKind = (): BurdenCode[] => BURDEN_CODES.filter((b) => BURDEN_RULES[b].byCategoryKind)

/** 負担 b と人の組が表 BD の起きる行か(perPerson ⇔ 人がある) */
export const burdenPairOk = (b: BurdenCode, userId: number | null) => BURDEN_RULES[b].perPerson === (userId !== null)

/** 画面の名前(自費は「{呼び名}自費」。呼び名が分からなければ「自費」) */
export function burdenLabel(b: BurdenCode, personName: string | null): string {
  const r = BURDEN_RULES[b]
  return r.perPerson && personName !== null ? `${personName}${r.label}` : r.label
}

/** 画面の選択肢(並びは order、perPerson は人の並びのまま展開する) */
export type BurdenOption = { burden: BurdenCode; userId: number | null; label: string }

export function burdenOptions(people: readonly { userId: number; name: string }[]): BurdenOption[] {
  return [...BURDEN_CODES]
    .sort((a, b) => BURDEN_RULES[a].order - BURDEN_RULES[b].order)
    .flatMap((b): BurdenOption[] => (BURDEN_RULES[b].perPerson ? people.map((p) => ({ burden: b, userId: p.userId, label: burdenLabel(b, p.name) })) : [{ burden: b, userId: null, label: burdenLabel(b, null) }]))
}

/** 負担と自費の人の組を、選択肢の値の文字にする(select の value。組ごとに 1 つ) */
export const burdenKey = (v: { burden: BurdenCode; burdenUserId: number | null }) => `${v.burden}:${v.burdenUserId ?? ''}`

/** 選択肢の値の文字から組を戻す。選択肢に無ければ null */
export function burdenOfKey(options: readonly BurdenOption[], key: string): { burden: BurdenCode; burdenUserId: number | null } | null {
  const o = options.find((x) => burdenKey({ burden: x.burden, burdenUserId: x.userId }) === key)
  return o ? { burden: o.burden, burdenUserId: o.userId } : null
}

/** 欄の選択肢: 世帯の人からの選択肢に、今の組が無ければ足す(世帯に居なくなった人の自費を黙って家計費に変えない。送ると口が invalid_burden で断る) */
export function burdenChoices(people: readonly { userId: number; name: string }[], current: { burden: BurdenCode; burdenUserId: number | null }): BurdenOption[] {
  const listed = burdenOptions(people)
  const key = burdenKey(current)
  return listed.some((o) => burdenKey({ burden: o.burden, burdenUserId: o.userId }) === key)
    ? listed
    : [...listed, { burden: current.burden, userId: current.burdenUserId, label: burdenLabel(current.burden, '?') }]
}
