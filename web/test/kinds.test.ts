// 表 M 商品カテゴリの種類と D1 の一致・移行(shared/kinds.ts)。計算だけのテストは kinds.unit.test.ts
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { KIND_CODES } from '../shared/kinds'

describe('表 M と category_kinds', () => {
  it('category_kinds の code は表 M の code と同じ(種類は外部キーでこの一覧に限られる)', async () => {
    const { results } = await env.DB.prepare('SELECT code FROM category_kinds ORDER BY code').all<{ code: string }>()
    expect(results.map((r) => r.code)).toEqual([...KIND_CODES].sort())
  })
})

describe('移行 0003: 貯蓄から', () => {
  it('初めからの費目「貯蓄から」は種類 savings で、ほかの費目の後ろに並ぶ', async () => {
    const row = await env.DB.prepare("SELECT kind, sort_order AS sortOrder, retired_at AS retiredAt FROM categories WHERE name = '貯蓄から'").first<{ kind: string; sortOrder: number; retiredAt: string | null }>()
    expect(row).toMatchObject({ kind: 'savings', retiredAt: null })
    const max = await env.DB.prepare("SELECT MAX(sort_order) AS m FROM categories WHERE name <> '貯蓄から'").first<{ m: number }>()
    expect(row!.sortOrder).toBeGreaterThan(max!.m)
  })
})
