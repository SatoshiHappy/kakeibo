// 入出金の出所の印の表(shared/origins.ts)の計算だけのテスト(D1 を使わない。ミューテーションテストの対象)
import { describe, expect, it } from 'vitest'
import { ORIGIN_CODES, ORIGIN_RULES, originsWith } from '../shared/origins'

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
})
