// 毎日の判定(基盤の表 DJ): Worker の scheduled が世帯の今の DO の runDaily を呼び、DO が判定の部分(繰り返し入力・在庫の通知)と書き出しを流す
import { env, runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CURRENT_STORES } from '../worker/domain/store'
import { storeStub } from '../worker/household-store'
import worker from '../worker/index'
import type { Bindings } from '../worker/types'
import { accessToken, atTime, request, serveTestCerts } from './helpers'
import { addUser, clearTables } from './db'

const bindings = env as unknown as Bindings
const FAMILY = 'alice@example.com'
const LATEST = `backups/${CURRENT_STORES.family}/latest.json`
const AT = Date.parse('2026-11-20T00:00:00Z')
let seq = 0

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const vapidPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
/** 在庫の通知が通る VAPID の鍵(テストのたびに作る。無ければ在庫の通知の部分が投げる = vapid_not_configured) */
const vapid: Partial<Bindings> = {
  VAPID_PUBLIC_KEY: b64url((await crypto.subtle.exportKey('raw', vapidPair.publicKey)) as ArrayBuffer),
  VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey('jwk', vapidPair.privateKey)) as JsonWebKey).d,
  VAPID_SUBJECT: 'mailto:test@example.com',
}
/** put だけを差し替えた運用のバケット(ほかのメソッドは本物。束縛はスプレッドで写すとメソッドが落ちる) */
const opsWithPut = (put: R2Bucket['put']) =>
  new Proxy(bindings.OPS, {
    get(target, prop) {
      if (prop === 'put') return put
      const v: unknown = Reflect.get(target, prop)
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
/** 置くと投げる運用のバケット(書き出しが投げる) */
const failingOps = opsWithPut(() => Promise.reject(new Error('ops_down')))

const family = () => storeStub(bindings, CURRENT_STORES.family)
type Patchable = { env: Bindings }

/** DO の環境の値をテストの間だけ差し替える(DO は自分の環境を持つので、Worker の vars は届かない) */
async function withStoreEnv<T>(vars: Partial<Bindings>, fn: () => Promise<T>): Promise<T> {
  const original = await runInDurableObject(family(), (instance) => {
    const o = (instance as unknown as Patchable).env
    ;(instance as unknown as Patchable).env = { ...o, ...vars }
    return o
  })
  try {
    return await fn()
  } finally {
    await runInDurableObject(family(), (instance) => {
      ;(instance as unknown as Patchable).env = original
    })
  }
}

const headers = async () => ({ 'cf-access-jwt-assertion': await accessToken({ email: FAMILY }), 'content-type': 'application/json' })
/** その日に作る繰り返し入力を 1 つ登録する */
async function registerDue() {
  const body = { clientRequestId: `dj-${++seq}`, name: '家賃', itemCategoryId: 4, amount: 50000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 20 }
  const res = await atTime('2026-11-20T00:00:00Z', async () => request('/api/recurring', { method: 'POST', headers: await headers(), body: JSON.stringify(body) }))
  expect(res.status).toBe(201)
}
const made = async () => (await (await request('/api/expenses?month=2026-11', { headers: await headers() })).json<{ expenses: unknown[] }>()).expenses.length
/** 書き出しを置いたか(前の latest.json を消してから確かめる) */
const exported = async () => (await env.OPS.head(LATEST)) !== null
/** runDaily の誤り(通れば null)。RPC の Promise は await で受ける(expect の rejects に渡すと受けきれない = household-store.test.ts の bootFails と同じ) */
async function runDailyOf(stub: { runDaily(at: number): Promise<void> }): Promise<unknown> {
  try {
    await stub.runDaily(AT)
    return null
  } catch (e) {
    return e
  }
}
const daily = () => runDailyOf(family())

beforeEach(async () => {
  serveTestCerts()
  await addUser(FAMILY)
  await clearTables('entries', 'recurring_entries', 'stock_items')
  await registerDue()
  await env.OPS.delete(LATEST)
})
afterEach(() => vi.restoreAllMocks())

describe('表 DJ 毎日の判定', () => {
  it('DJ1 DO が起きない(取り込みファイルが無い)→ runDaily が投げる。Worker は記録して投げ直す', async () => {
    expect(await runDailyOf(storeStub(bindings, 'family-71'))).toBeInstanceOf(Error)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = { getByName: () => ({ runDaily: () => Promise.reject(new Error('import_missing')) }) } as unknown as Bindings['HOUSEHOLD']
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext
    await worker.scheduled({ cron: '0 0 * * *', scheduledTime: AT, noRetry: () => {} } as ScheduledController, { ...bindings, HOUSEHOLD: down }, ctx)
    const [result] = await Promise.allSettled(waits)
    expect(result?.status).toBe('rejected')
    expect(log).toHaveBeenCalledWith('daily_do_failed', 'family', 'import_missing')
  })

  it('DJ2 一覧の名前でない DO(予行・戻し先)→ 投げ、判定も書き出しもしない', async () => {
    const name = 'family-72'
    await env.OPS.put(`imports/${name}.json`, JSON.stringify({ head: { format: 1, householdKey: 'family', migrations: [], sqliteSequence: [], source: 'blank', codeVersion: 'test', exportedAt: '2026-11-28T00:00:00.000Z', fingerprint: '' }, schema: [], tables: [] }))
    await storeStub(bindings, name).exportNow() // 起こす(取り込みの後の書き出しまで済ませる)
    const before = await env.OPS.head(`backups/${name}/latest.json`)
    expect(await runDailyOf(storeStub(bindings, name))).toMatchObject({ message: expect.stringContaining('daily_not_listed') })
    expect((await env.OPS.head(`backups/${name}/latest.json`))?.etag).toBe(before?.etag)
  })

  it('DJ4 凍結中 → 判定を流さず、書き出す', async () => {
    expect(await withStoreEnv({ WRITES_FROZEN: '1', ...vapid }, daily)).toBeNull()
    expect(await made()).toBe(0)
    expect(await exported()).toBe(true)
  })
  it('DJ5 凍結中で書き出しが投げた → 書き出しの誤りを投げる', async () => {
    expect(await withStoreEnv({ WRITES_FROZEN: '1', ...vapid, OPS: failingOps }, daily)).toMatchObject({ message: expect.stringContaining('ops_down') })
    expect(await made()).toBe(0)
  })
  it('DJ7 凍結でなく判定が全部通った → 繰り返し入力を作り、書き出す', async () => {
    expect(await withStoreEnv(vapid, daily)).toBeNull()
    expect(await made()).toBe(1)
    expect(await exported()).toBe(true)
  })
  it('DJ8 判定が全部通り、書き出しが投げた → 書き出しの誤りを投げる(作った繰り返し入力は残る)', async () => {
    expect(await withStoreEnv({ ...vapid, OPS: failingOps }, daily)).toMatchObject({ message: expect.stringContaining('ops_down') })
    expect(await made()).toBe(1)
  })
  it('DJ10 判定の部分が投げた(VAPID の鍵が無い)→ 残りの部分と書き出しを流し、部分の誤りを投げる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await withStoreEnv({ VAPID_PRIVATE_KEY: undefined }, daily)).toMatchObject({ message: 'vapid_not_configured' })
    expect(await made()).toBe(1)
    expect(await exported()).toBe(true)
  })
  it('DJ11 判定の部分も書き出しも投げた → 書き出しの誤りを投げる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await withStoreEnv({ VAPID_PRIVATE_KEY: undefined, OPS: failingOps }, daily)).toMatchObject({ message: expect.stringContaining('ops_down') })
    expect(await made()).toBe(1)
  })

  describe('運用の操作を流している最中(書き出しが止まっている間)', () => {
    /** 置くのが release まで終わらない運用のバケット(exportNow を流している最中にする) */
    function stalledOps() {
      let release = () => {}
      const gate = new Promise<void>((r) => (release = r))
      const ops = opsWithPut((async (...a: Parameters<R2Bucket['put']>) => (await gate, bindings.OPS.put(...a))) as R2Bucket['put'])
      return { ops, release }
    }
    /** 運用の操作(exportNow)を流している最中に runDaily を呼び、書き出さずに daily_export_busy を記録したかと、runDaily の誤りを返す */
    async function busyCase(vars: Partial<Bindings>) {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { ops, release } = stalledOps()
      const result = await withStoreEnv({ ...vars, OPS: ops }, async () => {
        const running = family().exportNow()
        const r = await daily()
        release()
        await running
        return r
      })
      expect(log).toHaveBeenCalledWith('daily_export_busy', CURRENT_STORES.family)
      return result
    }
    it('DJ3 凍結中 → 書き出さずに daily_export_busy を記録する', async () => {
      expect(await busyCase({ WRITES_FROZEN: '1', ...vapid })).toBeNull()
      expect(await made()).toBe(0)
    })
    it('DJ6 凍結でなく判定が全部通った → 書き出さずに daily_export_busy を記録する', async () => {
      expect(await busyCase(vapid)).toBeNull()
      expect(await made()).toBe(1)
    })
    it('DJ9 判定の部分が投げた → 書き出さずに daily_export_busy を記録し、部分の誤りを投げる', async () => {
      expect(await busyCase({ VAPID_PRIVATE_KEY: undefined })).toMatchObject({ message: 'vapid_not_configured' })
      expect(await made()).toBe(1)
    })
  })
})
