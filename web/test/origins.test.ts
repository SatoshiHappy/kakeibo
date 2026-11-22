// 入出金の出所の印の表(shared/origins.ts)と D1 の参照の表 entry_origins の一致。計算だけのテストは origins.unit.test.ts
import { describe, expect, it } from 'vitest'
import { ORIGIN_CODES } from '../shared/origins'
import { originCodes } from './db'

describe('出所の印の表と entry_origins', () => {
  it('entry_origins の code は印の表の code と同じ(出所は外部キーでこの一覧に限られる)', async () => {
    expect(await originCodes()).toEqual([...ORIGIN_CODES].sort())
  })
})
