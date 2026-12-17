// 表 M 商品カテゴリの種類と D1 の一致・移行(shared/kinds.ts)。計算だけのテストは kinds.unit.test.ts
import { beforeEach, describe, expect, it } from 'vitest'
import { KIND_CODES } from '../shared/kinds'
import { accessToken, request, serveTestCerts } from './helpers'
import { addUser, kindCodes } from './db'

let token: string
beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com')
  token = await accessToken()
})

describe('表 M と category_kinds', () => {
  it('category_kinds の code は表 M の code と同じ(種類は外部キーでこの一覧に限られる)', async () => {
    expect(await kindCodes()).toEqual([...KIND_CODES].sort())
  })
})

describe('移行 0003: 貯蓄から', () => {
  it('初めからの商品カテゴリ「貯蓄から」は、ほかの商品カテゴリの後ろに並ぶ(移行 0023 で変動費にしてやめた = へそくりからは負担で選ぶ。表 BD)', async () => {
    type C = { name: string; kind: string; sortOrder: number; retired: boolean }
    const { itemCategories } = await (await request('/api/item-categories', { headers: { 'cf-access-jwt-assertion': token } })).json<{ itemCategories: C[] }>()
    const row = itemCategories.find((c) => c.name === '貯蓄から')
    expect(row).toMatchObject({ kind: 'variable', retired: true })
    expect(row!.sortOrder).toBeGreaterThan(Math.max(...itemCategories.filter((c) => c.name !== '貯蓄から').map((c) => c.sortOrder)))
  })
})
