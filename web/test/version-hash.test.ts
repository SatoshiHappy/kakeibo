/// <reference types="vite/client" />
// バージョンの上げ忘れを落とす(基盤 §3.2): API の契約のバージョン(CONTRACT_VERSION)と Service Worker のキャッシュの名前(sw.js の CACHE)は、
// 中身の sha256 の頭 12 字にする。中身が変わって値が古いままなら落ち、入れる値を出す(手で上げる番号をやめた。2026-11-26 棚卸しの直し 5)
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CONTRACT_VERSION } from '../shared/contract-version'
import { contracts } from '../shared/contracts'
// テストのたびにファイルから読む(watch でも sw.js の直しを拾う)
import swSource from '../public/sw.js?raw'

async function hash12(text: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12)
}

/**
 * 形だけを残す: schema の説明の文(describe。外の AI への説明)を除き、キーと必須の欄の並びをそろえる(並べ替え・説明の直しでバージョンを変えない)。
 * properties の下は欄の名前なので、description という名前の欄は残す(names = キーが欄の名前の object)
 */
function canonical(value: unknown, names = false): unknown {
  if (Array.isArray(value)) return value.map((v) => canonical(v))
  if (value === null || typeof value !== 'object') return value
  const entries = Object.entries(value).filter(([k, v]) => names || !(k === 'description' && typeof v === 'string'))
  return Object.fromEntries(
    entries
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, names ? canonical(v) : k === 'required' && Array.isArray(v) ? [...v].sort() : canonical(v, k === 'properties')]),
  )
}

/** 入力は入る前の形・応答は出る形。z.undefined()(問い合わせの「付けない」)は JSON Schema に無いので「何も通さない」で表す */
const shape = (schema: z.ZodType | undefined, io: 'input' | 'output') =>
  schema === undefined
    ? null
    : canonical(z.toJSONSchema(schema, { io, unrepresentable: ({ zodSchema }) => (zodSchema._zod.def.type === 'undefined' ? { not: {} } : 'throw') }))

/** 契約の形: キーの順によらない。検査の関数(refine)は形に入らない(入力の規則を変えても古い画面は 400 で知る)。FormData の API は欄の名前と種類 */
function contractShape() {
  const keys = Object.keys(contracts).sort() as (keyof typeof contracts)[]
  return JSON.stringify(
    keys.map((key) => {
      const c: { query?: z.ZodType; body?: z.ZodType; form?: Record<string, string>; response: { kind: string; schema?: z.ZodType; contentType?: string } } = contracts[key]
      return [key, shape(c.query, 'input'), shape(c.body, 'input'), canonical(c.form ?? null, true), c.response.kind, c.response.contentType ?? null, shape(c.response.schema, 'output')]
    }),
  )
}

/** 改行を LF にそろえる(CRLF の取り出しでも同じ行を見つけ、同じ hash にする) */
const sw = swSource.replace(/\r\n/g, '\n')
const CACHE_LINE = /^const CACHE = 'kakeibo-shell-([0-9a-f]*)'$/m

describe('バージョンを中身の hash から決める', () => {
  it('CONTRACT_VERSION は契約の形の hash(違えば、出した値を shared/contract-version.ts に入れる)', async () => {
    expect(CONTRACT_VERSION, '契約の形が変わった。CONTRACT_VERSION をこの値にする').toBe(await hash12(contractShape()))
  })

  it('契約の形に、キー・問い合わせ・体・FormData の欄・応答の名前と型が入り、説明の文は入らない(形を読めていることの確かめ)', () => {
    const s = contractShape()
    expect(s).toContain('["GET /api/me",null,null,null,"json",null,{')
    expect(s).toContain('"body","image/jpeg",null]')
    // 応答の description という名前の欄(明細データの店名)は形に入る
    expect(s).toContain('"description":{"type":"string"}')
    expect(s).toContain('"displayName":{"type":"string"}')
    expect(s).toMatch(/\["GET \/api\/home",\{[^\]]*"month"/)
    expect(s).toContain('"baseUpdatedAt":{"minLength":1,"type":"string"}')
    expect(s).toContain('["POST /api/receipts",null,null,{"clientRequestId":"text","images":"files"}')
    // 外の AI への説明(inputs.ts の describe)は形に入らない
    expect(s).not.toContain('真上の商品から引く')
  })

  it("sw.js の CACHE は、その名前を除いた sw.js の hash(違えば、出した値を CACHE の 'kakeibo-shell-' の後に入れる)", async () => {
    const current = CACHE_LINE.exec(sw)
    expect(current, "sw.js に const CACHE = 'kakeibo-shell-…' の行が 1 つある").not.toBeNull()
    const expected = await hash12(sw.replace(CACHE_LINE, "const CACHE = 'kakeibo-shell-'"))
    expect(current![1], 'sw.js が変わった。CACHE の名前をこの値にする').toBe(expected)
  })
})
