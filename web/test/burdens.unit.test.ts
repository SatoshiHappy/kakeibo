// 負担の印の表(shared/burdens.ts。データと照合 表 BD)
import { describe, expect, it } from 'vitest'
import { BURDEN_CODES, BURDEN_RULES, burdenChoices, burdenKey, burdenLabel, burdenOfKey, burdenOptions, burdenPairOk, burdensByCategoryKind, DEFAULT_BURDEN } from '../shared/burdens'

describe('表 BD 負担の印', () => {
  it('並びは表 BD の行の順。区分を商品カテゴリの種類にするのは家計費だけ。初めの値は家計費', () => {
    expect(BURDEN_CODES).toEqual(['household', 'extra', 'savings', 'personal'])
    expect(burdensByCategoryKind()).toEqual(['household'])
    expect(DEFAULT_BURDEN).toBe('household')
  })
  it('人を持つのは自費だけ(BD4 と、BD5・BD6 の起きない組)', () => {
    expect(BURDEN_CODES.filter((b) => BURDEN_RULES[b].perPerson)).toEqual(['personal'])
    expect(burdenPairOk('personal', 1)).toBe(true)
    expect(burdenPairOk('personal', null)).toBe(false)
    expect(burdenPairOk('household', null)).toBe(true)
    expect(burdenPairOk('extra', 1)).toBe(false)
  })
  it('名前: 自費は「{呼び名}自費」(呼び名が無ければ「自費」)。ほかは名前のまま', () => {
    expect(burdenLabel('personal', 'さと')).toBe('さと自費')
    expect(burdenLabel('personal', null)).toBe('自費')
    expect(burdenLabel('savings', 'さと')).toBe('へそくりから')
    expect(burdenLabel('extra', null)).toBe('特別費')
    expect(burdenLabel('household', null)).toBe('家計費')
  })
  it('選択肢の並び: 家計費・人ごとの自費(渡した順)・へそくりから・特別費', () => {
    expect(burdenOptions([{ userId: 1, name: 'さと' }, { userId: 2, name: 'みさ' }])).toEqual([
      { burden: 'household', userId: null, label: '家計費' },
      { burden: 'personal', userId: 1, label: 'さと自費' },
      { burden: 'personal', userId: 2, label: 'みさ自費' },
      { burden: 'savings', userId: null, label: 'へそくりから' },
      { burden: 'extra', userId: null, label: '特別費' },
    ])
    // 利用者が居なければ自費は出ない(人を選べないため)
    expect(burdenOptions([]).map((o) => o.burden)).toEqual(['household', 'savings', 'extra'])
  })
})

describe('負担の選択肢の値', () => {
  it('組を文字にして戻せる(人ごとの自費も別の値)。選択肢に無い値は null', () => {
    const options = burdenOptions([
      { userId: 1, name: 'さと' },
      { userId: 2, name: 'みさ' },
    ])
    for (const o of options) expect(burdenOfKey(options, burdenKey({ burden: o.burden, burdenUserId: o.userId }))).toEqual({ burden: o.burden, burdenUserId: o.userId })
    expect(new Set(options.map((o) => burdenKey({ burden: o.burden, burdenUserId: o.userId }))).size).toBe(options.length)
    expect(burdenOfKey(options, 'personal:9')).toBeNull()
  })
})

describe('負担の欄の選択肢', () => {
  const people = [{ userId: 1, name: 'さと' }]
  it('今の組が世帯の人の選択肢にあれば、そのまま', () => {
    expect(burdenChoices(people, { burden: 'personal', burdenUserId: 1 })).toEqual(burdenOptions(people))
  })
  it('今の組が無い(世帯に居なくなった人の自費)なら、最後に足して選んだまま出す(家計費に変えない)', () => {
    const choices = burdenChoices(people, { burden: 'personal', burdenUserId: 9 })
    expect(choices.slice(0, -1)).toEqual(burdenOptions(people))
    expect(choices.at(-1)).toEqual({ burden: 'personal', userId: 9, label: burdenLabel('personal', '?') })
  })
})
