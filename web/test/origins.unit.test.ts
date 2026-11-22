// 入出金の出所の印の表(shared/origins.ts)の計算だけのテスト(D1 を使わない。ミューテーションテストの対象)
import { describe, expect, it } from 'vitest'
import { ORIGIN_CODES, ORIGIN_RULES, originHas, originsWith } from '../shared/origins'

describe('出所の印', () => {
  it('人が入れたのは人の出所だけ。明細データの代わりは未登録の支出だけ(手数料の支出はどちらでもない)', () => {
    expect(ORIGIN_RULES.person).toEqual({ byPerson: true, standsForRow: false })
    expect(ORIGIN_RULES.statement_purchase).toEqual({ byPerson: false, standsForRow: true })
    expect(ORIGIN_RULES.statement_fee).toEqual({ byPerson: false, standsForRow: false })
  })
  it('印の立つ出所を、出所の一覧の順で返す', () => {
    expect(originsWith('byPerson')).toEqual(['person'])
    expect(originsWith('standsForRow')).toEqual(['statement_purchase'])
    expect(Object.keys(ORIGIN_RULES)).toEqual([...ORIGIN_CODES])
  })
  it('紐づけていない明細データ(出所が null)はどの印も立たない。出所があれば印の表のとおり', () => {
    expect(originHas(null, 'byPerson')).toBe(false)
    expect(originHas(null, 'standsForRow')).toBe(false)
    expect(originHas('person', 'byPerson')).toBe(true)
    expect(originHas('person', 'standsForRow')).toBe(false)
    expect(originHas('statement_purchase', 'standsForRow')).toBe(true)
  })
})
