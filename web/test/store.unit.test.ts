// 世帯の DO の名前と移行の段取り(worker/domain/store.ts。基盤 §9.3・§9.4・表 IM)
import { describe, expect, it } from 'vitest'
import { importRefusal, migrationPlan, parseStoreName } from '../worker/domain/store'

describe('DO の名前', () => {
  it('<世帯のキー>-<1 から始まる番号> を読み、形が違う・知らないキーなら null', () => {
    expect(parseStoreName('family-1')).toEqual({ key: 'family', no: 1 })
    expect(parseStoreName('mother-12')).toEqual({ key: 'mother', no: 12 })
    for (const bad of ['family-0', 'family-01', 'family', 'family-1a', 'Family-1', 'friend-1', ' family-1', 'family-1 ', '-1']) expect(parseStoreName(bad), bad).toBeNull()
  })
})

describe('移行の段取り(表 IM の IM1)', () => {
  const code = ['0001_a', '0002_b', '0003_c']
  it('当てた移行がコードの頭からの並びなら、残りを返す(全部当てていれば空)', () => {
    expect(migrationPlan([], code)).toEqual({ kind: 'ok', pending: code })
    expect(migrationPlan(['0001_a'], code)).toEqual({ kind: 'ok', pending: ['0002_b', '0003_c'] })
    expect(migrationPlan(code, code)).toEqual({ kind: 'ok', pending: [] })
  })
  it('コードの知らない移行の行がある・並びが違う → unknown', () => {
    expect(migrationPlan([...code, '0004_d'], code)).toEqual({ kind: 'unknown' })
    expect(migrationPlan(['0002_b'], code)).toEqual({ kind: 'unknown' })
    expect(migrationPlan(['0001_a', '0003_c'], code)).toEqual({ kind: 'unknown' })
  })
})

describe('取り込みファイルの頭(表 IM の IM3)', () => {
  const code = ['0001_a', '0002_b']
  it('世帯のキーが同じで、移行の一覧がコードの頭からの並びなら入れてよい', () => {
    expect(importRefusal({ householdKey: 'family', migrations: [] }, 'family', code)).toBeNull()
    expect(importRefusal({ householdKey: 'family', migrations: ['0001_a'] }, 'family', code)).toBeNull()
    expect(importRefusal({ householdKey: 'family', migrations: code }, 'family', code)).toBeNull()
  })
  it('世帯のキーが違う → household_key_mismatch(移行の一覧より先に見る)・頭からの並びでない → migrations_not_prefix', () => {
    expect(importRefusal({ householdKey: 'mother', migrations: ['x'] }, 'family', code)).toBe('household_key_mismatch')
    expect(importRefusal({ householdKey: 'family', migrations: ['0002_b'] }, 'family', code)).toBe('migrations_not_prefix')
    expect(importRefusal({ householdKey: 'family', migrations: [...code, '0003_c'] }, 'family', code)).toBe('migrations_not_prefix')
  })
})
