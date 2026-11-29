// レシートの口: 置く順・送り直し・表 R・読み取りの回(§1.7・§2.1・表 R)
import { env } from 'cloudflare:workers'
import { APICallError } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { models } from '../worker/ai/model'
import { accessToken, atTime, request, serveTestCerts } from './helpers'
import { deleteUnsavedReceipt, restartRead, writeReadFailure, writeReadResult } from '../worker/db/receipts'
import { addUser, receiptAi, receiptImageKeys, runWrites, setReceiptAttempt, setStoredAiResult } from './db'
import { withStoreEnv } from './store-db'

type Gen = ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer O
  ? O extends { doGenerate?: infer G }
    ? G
    : never
  : never
const ai = { doGenerate: undefined as unknown }

const goodRead = {
  storeName: 'テストストア',
  purchasedOn: '2026-11-10',
  paymentMethod: 'rakuten_card',
  items: [{ name: '牛乳', baseAmount: 200, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
  adjustments: [{ kind: 'tax', amount: 16, taxRate: 8 }],
  printedTotal: 216,
}

function textResult(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 10, text: 10, reasoning: 0 },
    },
    warnings: [],
  }
}

const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'r.jpg', { type: 'image/jpeg' })
let token: string
let seq = 0

beforeEach(async () => {
  serveTestCerts()
  await addUser('alice@example.com', 'アリス')
  token = await accessToken()
  ai.doGenerate = textResult(JSON.stringify(goodRead))
  vi.spyOn(models, 'languageModel').mockImplementation(() => new MockLanguageModelV4({ doGenerate: ai.doGenerate as Gen }))
})
afterEach(() => vi.useRealTimers())

async function upload(files: File[] = [jpeg()], clientRequestId = `r-${++seq}`) {
  const form = new FormData()
  form.set('clientRequestId', clientRequestId)
  for (const f of files) form.append('images', f)
  return request('/api/receipts', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
}
const auth = () => ({ 'cf-access-jwt-assertion': token })
const get = (path: string) => request(path, { headers: auth() })
const post = (path: string) => request(path, { method: 'POST', headers: auth() })


describe('段 7 の前に保存した読み取りの結果', () => {
  it('商品の商品カテゴリが前の名前(categoryId)でも、今の名前(itemCategoryId)で返す', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    await setStoredAiResult(id, { storeName: '店', purchasedOn: null, paymentMethod: 'cash', items: [{ name: '牛乳', baseAmount: 200, taxRate: 8, categoryId: 5 }], adjustments: [], printedTotal: 216 })
    const res = await get(`/api/receipts/${id}`)
    expect(res.status).toBe(200)
    const body = await res.json<{ result: { items: Record<string, unknown>[] } }>()
    expect(body.result.items[0]).toMatchObject({ name: '牛乳', itemCategoryId: 5 })
    expect(body.result.items[0]).not.toHaveProperty('categoryId')
  })
})

describe('レシートの要求の鍵', () => {
  it('口が作る鍵の前置き(recurring- など)で始まる鍵は 400', async () => {
    expect((await upload([jpeg()], 'recurring-1-2026-12-27')).status).toBe(400)
    expect((await upload([jpeg()], 'stmt-purchase-x')).status).toBe(400)
    expect((await upload([jpeg()], 'my-recurring-1')).status).toBe(201) // 前置きで始まらなければ通る
  })
})

describe('画像を送る', () => {
  it('D1 に行が入り画像の置き場(バケット)に置かれ、stored_at が入る(読み取り待ち)', async () => {
    const res = await upload([jpeg(), jpeg()])
    expect(res.status).toBe(201)
    const { id } = await res.json<{ id: number }>()
    const body = await (await get(`/api/receipts/${id}`)).json<{ read: string; images: { stored: boolean }[] }>()
    expect(body.read).toBe('reading')
    expect(body.images).toEqual([
      { position: 1, stored: true },
      { position: 2, stored: true },
    ])
    const img = await get(`/api/receipts/${id}/images/1`)
    expect(img.status).toBe(200)
    expect(img.headers.get('cache-control')).toBe('private, no-cache')
    const etag = img.headers.get('etag')!
    expect(etag).toBeTruthy()
    await img.arrayBuffer()
    const again = await request(`/api/receipts/${id}/images/1`, { headers: { ...auth(), 'if-none-match': etag } })
    expect(again.status).toBe(304)
  })
  it('消したレシートの id は次のレシートに使わない(前の写真の ETag は新しいレシートの写真に当たらない)', async () => {
    const { id } = await (await upload([jpeg()])).json<{ id: number }>()
    const first = await get(`/api/receipts/${id}/images/1`)
    const etag = first.headers.get('etag')!
    await first.arrayBuffer()
    expect((await request(`/api/receipts/${id}`, { method: 'DELETE', headers: auth() })).status).toBe(204)
    const { id: again } = await (await upload([new File([new Uint8Array([0xff, 0xd8, 0xff, 9, 9])], 'b.jpg', { type: 'image/jpeg' })])).json<{ id: number }>()
    expect(again).not.toBe(id)
    expect((await get(`/api/receipts/${id}/images/1`)).status).toBe(404)
    const res = await request(`/api/receipts/${again}/images/1`, { headers: { ...auth(), 'if-none-match': etag } })
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).not.toBe(etag)
  })
  it('R3 写真を置くのを待つ間に下書きが捨てられた → 置いた後の tx は 0 行で、ほかの行に印を入れない(応答は今のまま 201 = 決定のレビューの I10)', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let putting = () => {}
    const started = new Promise<void>((r) => (putting = r))
    /** put だけが gate まで止まる画像の置き場(ほかのメソッドは本物。束縛はスプレッドで写すとメソッドが落ちる) */
    const stalled = new Proxy(env.RECEIPTS, {
      get(target, prop) {
        if (prop === 'put') return async (...a: Parameters<R2Bucket['put']>) => (putting(), await gate, target.put(...a))
        const v: unknown = Reflect.get(target, prop)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    await withStoreEnv({ RECEIPTS: stalled }, async () => {
      const sending = upload([jpeg()])
      await started
      const { drafts } = await (await get('/api/receipts')).json<{ drafts: { id: number }[] }>()
      const id = Math.max(...drafts.map((d) => d.id))
      expect((await request(`/api/receipts/${id}`, { method: 'DELETE', headers: auth() })).status).toBe(204)
      release()
      const res = await sending
      expect(res.status).toBe(201)
      expect((await get(`/api/receipts/${id}`)).status).toBe(404)
    })
  })
  it('同じ送信の ID の送り直しは下書きを増やさない', async () => {
    const draftCount = async () => (await (await get('/api/receipts')).json<{ drafts: unknown[] }>()).drafts.length
    const before = await draftCount()
    const a = await (await upload([jpeg()], 'same')).json<{ id: number }>()
    const res = await upload([jpeg()], 'same')
    expect(res.status).toBe(200)
    expect((await res.json<{ id: number }>()).id).toBe(a.id)
    expect(await draftCount()).toBe(before + 1)
  })
  it('JPEG 以外は受けない', async () => {
    const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })
    expect((await upload([png])).status).toBe(400)
  })
  it('画像が無い送信は受けない', async () => {
    expect((await upload([])).status).toBe(400)
  })
})

describe('読み取り', () => {
  it('型どおりの応答は読めたになり、結果が残る', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    const res = await post(`/api/receipts/${id}/read`)
    expect(res.status).toBe(200)
    const body = await res.json<{ read: string; result: typeof goodRead; model: string }>()
    expect(body.read).toBe('read')
    expect(body.result.items[0]?.name).toBe('牛乳')
    expect(body.model).toBe('anthropic/claude-sonnet-5-5')
  })
  it('読めたものはもう一度読まない', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    await post(`/api/receipts/${id}/read`)
    expect((await post(`/api/receipts/${id}/read`)).status).toBe(409)
  })
  it('型に合わない応答は読めなかった(invalid_output)', async () => {
    ai.doGenerate = textResult('{"nope":1}')
    const { id } = await (await upload()).json<{ id: number }>()
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ read: string; errorKind: string }>()
    expect(body).toMatchObject({ read: 'failed', errorKind: 'invalid_output' })
  })
  it('一覧に無い商品カテゴリを選んだ応答は読めなかった(invalid_output)', async () => {
    ai.doGenerate = textResult(JSON.stringify({ ...goodRead, items: [{ ...goodRead.items[0], itemCategoryId: 999 }] }))
    const { id } = await (await upload()).json<{ id: number }>()
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ errorKind: string }>()
    expect(body.errorKind).toBe('invalid_output')
  })
  it('在庫の品物: 渡した一覧(やめていない品物)に当たれば残す。無い品物・返品の商品は外し、個数が無ければ 1', async () => {
    const at = '2026-11-01T00:00:00Z'
    const stockItem = async (name: string) => {
      const res = await atTime(at, () => request('/api/stock', { method: 'POST', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ name, notifyDays: 7, count: 0 }) }))
      expect(res.status).toBe(201)
      return (await res.json<{ id: number }>()).id
    }
    const live = await stockItem(`洗剤-${++seq}`)
    const retired = await stockItem(`古い-${++seq}`)
    const retire = await request(`/api/stock/${retired}`, { method: 'PATCH', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ retired: true }) })
    expect(retire.status).toBe(200)
    let prompt = ''
    const items = [
      { name: '洗剤', baseAmount: 300, taxRate: 10, itemCategoryId: 1, stockItemId: live, stockQuantity: 2 },
      { name: '洗剤 2', baseAmount: 300, taxRate: 10, itemCategoryId: 1, stockItemId: live, stockQuantity: null },
      { name: '返品', baseAmount: -300, taxRate: 10, itemCategoryId: 1, stockItemId: live, stockQuantity: 1 },
      { name: '古い', baseAmount: 100, taxRate: 10, itemCategoryId: 1, stockItemId: retired, stockQuantity: 1 },
    ]
    ai.doGenerate = async (opts: { prompt: { content: { type: string; text?: string }[] }[] }) => {
      prompt = JSON.stringify(opts.prompt)
      return textResult(JSON.stringify({ ...goodRead, items }))
    }
    const { id } = await (await upload()).json<{ id: number }>()
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ read: string; result: { items: { stockItemId: number | null; stockQuantity: number | null }[] } }>()
    expect(body.read).toBe('read')
    expect(body.result.items.map((i) => [i.stockItemId, i.stockQuantity])).toEqual([[live, 2], [live, 1], [null, null], [null, null]])
    expect(prompt).toContain(`${live}: 洗剤-`)
    expect(prompt).not.toContain(`${retired}: 古い-`)
  })
  it('貯蓄からの商品カテゴリは AI に渡さず、選んだ応答は読めなかった(invalid_output。表 Z)', async () => {
    const { itemCategories } = await (await get('/api/item-categories')).json<{ itemCategories: { id: number; kind: string }[] }>()
    const sid = Math.min(...itemCategories.filter((c) => c.kind === 'savings').map((c) => c.id))
    let prompt = ''
    ai.doGenerate = async (opts: { prompt: { content: { type: string; text?: string }[] }[] }) => {
      prompt = JSON.stringify(opts.prompt)
      return textResult(JSON.stringify({ ...goodRead, items: [{ ...goodRead.items[0], itemCategoryId: sid }] }))
    }
    const { id } = await (await upload()).json<{ id: number }>()
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ errorKind: string }>()
    expect(prompt).toContain('1: 食費')
    expect(prompt).not.toContain(`${sid}: 貯蓄から`)
    expect(body.errorKind).toBe('invalid_output')
  })
  it('429 はクレジット切れ(quota)', async () => {
    ai.doGenerate = async () => {
      throw new APICallError({ message: 'rate', url: 'x', requestBodyValues: {}, statusCode: 429, isRetryable: false })
    }
    const { id } = await (await upload()).json<{ id: number }>()
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ errorKind: string }>()
    expect(body.errorKind).toBe('quota')
  })
  it('読めなかったものは読み直すと回が 1 増える', async () => {
    ai.doGenerate = textResult('broken')
    const { id } = await (await upload()).json<{ id: number }>()
    await post(`/api/receipts/${id}/read`)
    ai.doGenerate = textResult(JSON.stringify(goodRead))
    const body = await (await post(`/api/receipts/${id}/read`)).json<{ read: string }>()
    expect(body.read).toBe('read')
    expect((await receiptAi(id)).attempt).toBe(2)
  })
  it('前の回の遅れた応答は書かない', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    // 回 1 の読み取りの応答が届く前に、別の人が時間切れの後で読み直して回 2 にした状態を、AI の応答の中で作る
    ai.doGenerate = async () => {
      await setReceiptAttempt(id, 2)
      return textResult(JSON.stringify(goodRead))
    }
    expect((await post(`/api/receipts/${id}/read`)).status).toBe(200)
    expect(await receiptAi(id)).toMatchObject({ status: 'waiting', result: null })
  })
  it('読む間に捨てて作り直しても、新しいレシートは別の id で、捨てたレシートの読みを書かない(404)', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    let again = 0
    // 一番大きい id のレシートを捨てても、次のレシートはその id にならない(AUTOINCREMENT。移行 0010)
    ai.doGenerate = async () => {
      expect((await request(`/api/receipts/${id}`, { method: 'DELETE', headers: auth() })).status).toBe(204)
      again = (await (await upload()).json<{ id: number }>()).id
      return textResult(JSON.stringify(goodRead))
    }
    expect((await post(`/api/receipts/${id}/read`)).status).toBe(404)
    expect(again).not.toBe(id)
    expect(await receiptAi(again)).toMatchObject({ status: 'waiting', attempt: 1, result: null })
  })
  it('送信の ID が違う(読んだ後に作り直した別の)レシートは読み直さない', async () => {
    ai.doGenerate = textResult('broken')
    const { id } = await (await upload()).json<{ id: number }>()
    await post(`/api/receipts/${id}/read`)
    await runWrites(restartRead({ id, clientRequestId: 'r-other' }, 1, '2026-11-26T00:00:00Z'))
    expect(await receiptAi(id)).toMatchObject({ status: 'failed', attempt: 1 })
  })
  it('送信の ID が違う(読んだ後に作り直した別の)レシートには、AI の読みも失敗も書かない', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    const other = { id, clientRequestId: 'r-other' }
    await runWrites(writeReadResult(other, 1, JSON.stringify(goodRead), 'model-x'), writeReadFailure(other, 1, 'other', 'model-x'))
    expect(await receiptAi(id)).toMatchObject({ status: 'waiting', attempt: 1, result: null })
  })
})

describe('下書きを捨てる', () => {
  it('置き場(バケット)の画像と行が消える', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    const [key] = await receiptImageKeys(id)
    const res = await request(`/api/receipts/${id}`, { method: 'DELETE', headers: auth() })
    expect(res.status).toBe(204)
    expect(await env.RECEIPTS.get(key!)).toBeNull()
    expect((await get(`/api/receipts/${id}`)).status).toBe(404)
  })
  it('送信の ID が違う(読んだ後に作り直した別の)レシートは消さない', async () => {
    const { id } = await (await upload()).json<{ id: number }>()
    await runWrites(deleteUnsavedReceipt({ id, clientRequestId: 'r-other' }))
    expect((await get(`/api/receipts/${id}`)).status).toBe(200)
  })
})

describe('下書きの一覧(撮る画面。データと照合 §4.6)', () => {
  type Draft = { id: number; read: string; errorKind: string | null; storeName: string | null; printedTotal: number | null; imageCount: number }
  const drafts = async () => (await (await get('/api/receipts')).json<{ drafts: Draft[] }>()).drafts
  it('読めた下書きは店名・印字の合計・写真の枚数を添え、読み取り中は店名と合計が null', async () => {
    const a = (await (await upload([jpeg(), jpeg()])).json<{ id: number }>()).id
    const b = (await (await upload([jpeg()])).json<{ id: number }>()).id
    expect((await post(`/api/receipts/${a}/read`)).status).toBe(200)
    const list = await drafts()
    expect(list.find((d) => d.id === a)).toMatchObject({ read: 'read', storeName: 'テストストア', printedTotal: 216, imageCount: 2 })
    expect(list.find((d) => d.id === b)).toMatchObject({ read: 'reading', storeName: null, printedTotal: null, imageCount: 1 })
  })
  it('読めなかった下書きは種類(表 R の R4)を添え、読めた・読み取り中は null', async () => {
    ai.doGenerate = textResult('これは JSON ではない')
    const id = (await (await upload()).json<{ id: number }>()).id
    await post(`/api/receipts/${id}/read`)
    const waiting = (await (await upload()).json<{ id: number }>()).id
    const list = await drafts()
    expect(list.find((d) => d.id === id)).toMatchObject({ read: 'failed', errorKind: 'invalid_output' })
    expect(list.find((d) => d.id === waiting)).toMatchObject({ read: 'reading', errorKind: null })
  })
  it('店名が空文字(読めなかった)なら null', async () => {
    ai.doGenerate = textResult(JSON.stringify({ ...goodRead, storeName: '', printedTotal: null }))
    const id = (await (await upload()).json<{ id: number }>()).id
    await post(`/api/receipts/${id}/read`)
    expect((await drafts()).find((d) => d.id === id)).toMatchObject({ read: 'read', storeName: null, printedTotal: null })
  })
})
