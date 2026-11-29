// 世帯の DO の名前と移行の段取り(worker/domain/store.ts。基盤 §9.3・§9.4・表 IM)
import { describe, expect, it } from 'vitest'
import { CURRENT_STORES, importRefusal, isCallableStore, isListedStore, migrationPlan, parseHouseholdMap, parseOpFile, parseStoreName, writesRecords } from '../worker/domain/store'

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

describe('運用が呼べる DO の名前(基盤 §9.3)', () => {
  const current = { family: 'family-2', mother: 'mother-1' } as const
  it('一覧の名前と、同じ世帯のキーで一覧の番号より大きい番号は呼べる。小さい番号・形が違う名前は呼べない', () => {
    expect(isCallableStore('family-2', current)).toBe(true)
    expect(isCallableStore('family-3', current)).toBe(true)
    expect(isCallableStore('family-1', current)).toBe(false)
    expect(isCallableStore('mother-1', current)).toBe(true)
    expect(isCallableStore('friend-9', current)).toBe(false)
    expect(isCallableStore('family', current)).toBe(false)
  })
  it('凍結が止めるのは一覧の名前だけ', () => {
    expect(isListedStore('family-2', current)).toBe(true)
    expect(isListedStore('family-3', current)).toBe(false)
  })
})

describe('操作のファイルの名前(表 OW の OW3)', () => {
  it('<id>.<種類>(id = 英数字・_・-、種類を知っている = export・api)なら種類を返し、ほかは null(生の SQL の種類は無い)。suffix は最初の . の後', () => {
    expect(parseOpFile('a1.export')).toEqual({ kind: 'export', suffix: 'export' })
    expect(parseOpFile('c.api')).toEqual({ kind: 'api', suffix: 'api' })
    expect(parseOpFile('b_2-x.export')).toEqual({ kind: 'export', suffix: 'export' })
    for (const bad of ['d.sql', 'x.y.export', 'nokind', '.export', 'x.EXPORT', 'x.export.', 'x..export', 'あ.export']) expect(parseOpFile(bad).kind, bad).toBeNull()
    expect(parseOpFile('x.y.export').suffix).toBe('y.export')
    expect(parseOpFile('nokind').suffix).toBe('')
  })
  it('凍結が止める種類は api だけ(家族の記録を書きうる)', () => {
    expect(writesRecords('api')).toBe(true)
    expect(writesRecords('export')).toBe(false)
    expect(writesRecords('sql')).toBe(false)
    expect(writesRecords('y.api')).toBe(false)
  })
})

describe('世帯のキー → 今の DO の名前(基盤 §9.3)', () => {
  it('今の名前を固める(名前はデータの宛先。変えるのは戻しの手順 = §8.3 のときだけ、このテストも意図して直す)', () => {
    expect(CURRENT_STORES).toEqual({ family: 'family-1', mother: 'mother-1' })
  })
})

describe('世帯の対応(表 HD の HD3・HD4 の読み)', () => {
  it('JSON の object で、キーが小文字のメール・値が世帯のキーなら読める', () => {
    const map = parseHouseholdMap(JSON.stringify({ 'a@example.com': 'family', 'b@example.com': 'mother' }))
    expect(map && [...map]).toEqual([
      ['a@example.com', 'family'],
      ['b@example.com', 'mother'],
    ])
    expect(parseHouseholdMap('{}')?.size).toBe(0)
  })
  it('HD3 無い・JSON でない・object でない(配列・null・文字)・値が世帯のキーでない・キーが小文字でない → null', () => {
    for (const raw of [undefined, 'not json', '[]', 'null', '"family"', JSON.stringify({ 'a@example.com': 'other' }), JSON.stringify({ 'a@example.com': 1 }), JSON.stringify({ 'A@example.com': 'family' })])
      expect(parseHouseholdMap(raw), String(raw)).toBeNull()
  })
})
