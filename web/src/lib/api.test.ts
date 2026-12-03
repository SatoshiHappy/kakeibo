// 表 K の各行(基盤 §3.2)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, WRITES_FROZEN_HEADER } from '../../shared/contract-version'
import { ApiError, createApi, DRAFT_SAVE_TIMEOUT_MS, pathOf, RELOAD_FLAG, shownInBar, UPDATE_FLAG, type ApiDeps } from './api'
import { formBody } from '../../shared/form'

function setup(responses: (Response | Error)[], flag = false, updateFlag = false) {
  const store = new Map<string, string>([...(flag ? [[RELOAD_FLAG, '1'] as const] : []), ...(updateFlag ? [[UPDATE_FLAG, '1'] as const] : [])])
  const calls: { path: string; init: RequestInit }[] = []
  const deps: ApiDeps = {
    fetch: vi.fn(async (path: string, init: RequestInit) => {
      calls.push({ path, init })
      const r = responses.shift()!
      if (r instanceof Error) throw r
      return r
    }),
    storage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    reload: vi.fn(),
    onReloaded: vi.fn(),
  }
  return { api: createApi(deps), deps, store, calls }
}
const json = (status: number, body: unknown) => Response.json(body, { status })
/** 口が書き込みを止めている版の応答(見出し X-Writes-Frozen) */
const frozenJson = (status: number, body: unknown) => Response.json(body, { status, headers: { [WRITES_FROZEN_HEADER]: '1' } })

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('表 K', () => {
  it('K1: 2xx は応答を返し、両方の印(ログイン・版)を消す。X-Requested-With と契約の版の見出しを付ける', async () => {
    const { api, store, calls } = setup([json(200, { a: 1 })], true, true)
    expect(await api.request('GET /api/me')).toEqual({ a: 1 })
    expect(store.has(RELOAD_FLAG)).toBe(false)
    expect(store.has(UPDATE_FLAG)).toBe(false)
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers['X-Requested-With']).toBe('XMLHttpRequest')
    expect(headers[CONTRACT_VERSION_HEADER]).toBe(CONTRACT_VERSION)
  })
  it('K7: 版の印が無い 409 contract_mismatch は、下書きを残し終えてから版の印を付けて再読み込み(ログインの印があっても)', async () => {
    for (const flag of [false, true]) {
      const { api, deps, store } = setup([json(409, { error: 'contract_mismatch' })], flag)
      const order: string[] = []
      api.registerDraftSaver(async () => void order.push('saved'))
      vi.mocked(deps.reload).mockImplementation(() => void order.push('reload'))
      await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 409, code: 'contract_mismatch' })
      expect(order).toEqual(['saved', 'reload'])
      expect(store.get(UPDATE_FLAG)).toBe('1')
    }
  })
  it('K7: 同時に 401 と 409 contract_mismatch が来ても再読み込みは 1 回', async () => {
    const { api, deps } = setup([json(401, {}), json(409, { error: 'contract_mismatch' })])
    await Promise.allSettled([api.request('GET /api/me'), api.request('GET /api/receipts')])
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })
  it('K8: 版の印がある 409 contract_mismatch は再読み込みせず update_failed。読み込み直すで、下書きを残し終えてから版の印を付けたまま 1 回だけ再読み込み', async () => {
    const { api, deps, store } = setup([json(409, { error: 'contract_mismatch' })], false, true)
    const seen: string[] = []
    api.onAuthState((s) => seen.push(s))
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 409 })
    expect(deps.reload).not.toHaveBeenCalled()
    expect(seen).toEqual(['update_failed'])
    const order: string[] = []
    api.registerDraftSaver(async () => void order.push('saved'))
    vi.mocked(deps.reload).mockImplementation(() => void order.push('reload'))
    await api.reloadForUpdate()
    expect(store.get(UPDATE_FLAG)).toBe('1')
    expect(order).toEqual(['saved', 'reload'])
  })
  it('K3・K8: 再読み込みを始めた後(下書きの保存を待つ間)に押しても、2 回目の再読み込みはせず印も消さない', async () => {
    const { api, deps, store } = setup([json(409, { error: 'contract_mismatch' })], true)
    let finish: (() => void) | undefined
    api.registerDraftSaver(() => new Promise<void>((r) => (finish = r)))
    const pending = api.request('GET /api/me').catch(() => undefined)
    await vi.waitFor(() => expect(finish).toBeDefined()) // K7 が下書きの保存を待っている
    await api.relogin()
    finish!()
    await pending
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(store.get(RELOAD_FLAG)).toBe('1')
    expect(store.get(UPDATE_FLAG)).toBe('1')
  })
  it('K1: 印がある(K2・K7 で読み込み直した後の)最初の 2xx だけ、端末の画面を取り直させる', async () => {
    for (const [login, update] of [[false, true], [true, false], [true, true]] as const) {
      const after = setup([json(200, {}), json(200, {})], login, update)
      await after.api.request('GET /api/me')
      await after.api.request('GET /api/me')
      expect(after.deps.onReloaded).toHaveBeenCalledTimes(1)
    }
    const plain = setup([json(200, {})])
    await plain.api.request('GET /api/me')
    expect(plain.deps.onReloaded).not.toHaveBeenCalled()
  })
  it('帯が扱う誤り(401・409 contract_mismatch・利用者の表に無い 403)だけを shownInBar とする(CSRF の 403・ほかの 409 は違う)', async () => {
    const { api } = setup([json(401, {}), json(409, { error: 'contract_mismatch' }), json(403, { error: 'forbidden' }), json(403, { error: 'csrf' }), json(409, { error: 'changed' })], true, true)
    const errs = []
    for (let i = 0; i < 5; i++) errs.push(await api.request('GET /api/me').catch((e: unknown) => e))
    expect(errs.map(shownInBar)).toEqual([true, true, true, false, false])
  })
  it('K5: contract_mismatch でない 409(changed など)は誤りとして返し、再読み込みしない', async () => {
    const { api, deps } = setup([json(409, { error: 'changed' })])
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 409, code: 'changed' })
    expect(deps.reload).not.toHaveBeenCalled()
  })
  it('K1: 204 は undefined。JSON の体には Content-Type を付ける', async () => {
    const { api, calls } = setup([new Response(null, { status: 204 })])
    expect(await api.request('DELETE /api/push/subscriptions', {}, { endpoint: 'https://x.example/a' })).toBeUndefined()
    expect(calls[0]!.init).toMatchObject({ method: 'DELETE', body: '{"endpoint":"https://x.example/a"}' })
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })
  it('K2: 印が無い 401 は、下書きを残し終えてから印を付けて再読み込み', async () => {
    const { api, deps, store } = setup([json(401, { error: 'unauthenticated' })])
    const order: string[] = []
    api.registerDraftSaver(async () => void order.push('saved'))
    vi.mocked(deps.reload).mockImplementation(() => void order.push('reload'))
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 401 })
    expect(order).toEqual(['saved', 'reload'])
    expect(store.get(RELOAD_FLAG)).toBe('1')
  })
  it('K2: 同時に 2 つの 401 でも再読み込みは 1 回。下書きを残せなくても再読み込みする', async () => {
    const { api, deps } = setup([json(401, {}), json(401, {})])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.registerDraftSaver(async () => {
      throw new Error('idb')
    })
    await Promise.allSettled([api.request('GET /api/me'), api.request('GET /api/receipts')])
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })
  it('K2: 下書きの保存が終わらなくても(端末の置き場が答えない)、待つ上限の後に再読み込みする', async () => {
    vi.useFakeTimers()
    const { api, deps } = setup([json(401, {})])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.registerDraftSaver(() => new Promise(() => undefined))
    void api.request('GET /api/me').catch(() => undefined)
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_TIMEOUT_MS - 1)
    expect(deps.reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('draft_save_timeout')
  })
  it('K3: 印がある 401 は再読み込みせず login_failed。ログインし直すで、下書きを残し終えてから印を付けたまま 1 回だけ再読み込み', async () => {
    const { api, deps, store } = setup([json(401, {})], true)
    const seen: string[] = []
    api.onAuthState((s) => seen.push(s))
    await expect(api.request('GET /api/me')).rejects.toBeInstanceOf(ApiError)
    expect(deps.reload).not.toHaveBeenCalled()
    expect(seen).toEqual(['login_failed'])
    const order: string[] = []
    api.registerDraftSaver(async () => void order.push('saved'))
    vi.mocked(deps.reload).mockImplementation(() => void order.push('reload'))
    await api.relogin()
    expect(store.get(RELOAD_FLAG)).toBe('1')
    expect(order).toEqual(['saved', 'reload'])
  })
  it('K4: 403 は再読み込みせず forbidden(印があってもなくても)', async () => {
    for (const flag of [false, true]) {
      const { api, deps } = setup([json(403, { error: 'forbidden' })], flag)
      await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
      expect(deps.reload).not.toHaveBeenCalled()
      expect(api.authState()).toBe('not_registered')
    }
  })
  it('K4: 利用者の表に無い印は、次に通った応答(K1)で消える。体が forbidden でない 403(CSRF の文字)では立てない', async () => {
    const { api } = setup([json(403, { error: 'forbidden' }), json(200, {})])
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 403 })
    expect(api.authState()).toBe('not_registered')
    await api.request('GET /api/receipts')
    expect(api.authState()).toBe('ok')
    const other = setup([new Response('Forbidden', { status: 403 })])
    await expect(other.api.request('GET /api/me')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
    expect(other.api.authState()).toBe('ok')
  })
  it('K5: ほかの 4xx・5xx は応答の error、無ければ http_<status>', async () => {
    const { api } = setup([json(422, { error: 'bad_format', check: 'C2' }), new Response('x', { status: 500 })])
    // 理由の細目(check)も体として持つ
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 422, code: 'bad_format', body: { error: 'bad_format', check: 'C2' } })
    await expect(api.request('GET /api/receipts')).rejects.toMatchObject({ status: 500, code: 'http_500', body: null })
  })
  it('K6: 通信の失敗は offline(status なし)', async () => {
    const { api } = setup([new TypeError('Failed to fetch')])
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: null, code: 'offline', cause: expect.any(Error) })
  })
})

describe('表 K のメンテナンス(K9・K10)', () => {
  it('K9: 見出しの付いた 2xx は応答を返し、その場でメンテナンスに入る(下書きは残さない)。印は消す。K1 で抜ける', async () => {
    const { api, store } = setup([frozenJson(200, { a: 1 }), json(200, {})], true, true)
    const saver = vi.fn(async () => undefined)
    api.registerDraftSaver(saver)
    expect(await api.request('GET /api/me')).toEqual({ a: 1 })
    expect(api.authState()).toBe('maintenance')
    expect(saver).not.toHaveBeenCalled()
    expect(store.size).toBe(0)
    await api.request('GET /api/receipts')
    expect(api.authState()).toBe('ok')
  })
  it('K10: 503 writes_frozen は誤り(writes_frozen)として返し、その場でメンテナンスに入る。ほかの 503 は K5', async () => {
    const { api } = setup([frozenJson(503, { error: 'writes_frozen' })])
    await expect(api.request('POST /api/item-categories', {}, { name: 'x', kind: 'variable' })).rejects.toMatchObject({ status: 503, code: 'writes_frozen' })
    expect(api.authState()).toBe('maintenance')
    const other = setup([json(503, { error: 'unavailable' })])
    await expect(other.api.request('GET /api/me')).rejects.toMatchObject({ status: 503, code: 'unavailable' })
    expect(other.api.authState()).toBe('ok')
  })
  it('状態は最後の応答で決まる: K9 → K1 → K9 はメンテナンス、メンテナンスの間の 403 forbidden は利用者の表に無い(K4)', async () => {
    const { api } = setup([frozenJson(200, {}), json(200, {}), frozenJson(200, {}), json(403, { error: 'forbidden' })])
    const seen: string[] = []
    api.onAuthState((s) => void seen.push(s))
    await api.request('GET /api/me')
    await api.request('GET /api/receipts')
    await api.request('GET /api/me')
    expect(api.authState()).toBe('maintenance')
    await expect(api.request('GET /api/me')).rejects.toMatchObject({ status: 403 })
    expect(seen).toEqual(['maintenance', 'ok', 'maintenance', 'not_registered'])
  })
})

describe('契約の鍵からパスを作る(pathOf)', () => {
  it('パスの中の値を埋め、残りは params の並びで問い合わせにする。undefined は付けない', () => {
    expect(pathOf('GET /api/me')).toBe('/api/me')
    expect(pathOf('DELETE /api/contributions/:userId/payments/:month', { userId: 3, month: '2026-12' })).toBe('/api/contributions/3/payments/2026-12')
    expect(pathOf('GET /api/summary/trend', { from: '2026-01', to: '2026-11' })).toBe('/api/summary/trend?from=2026-01&to=2026-11')
    expect(pathOf('GET /api/review/search', { statementRow: 5, expense: undefined })).toBe('/api/review/search?statementRow=5')
  })
  it('値は符号にする', () => {
    expect(pathOf('GET /api/expenses/:id', { id: 'a/b' })).toBe('/api/expenses/a%2Fb')
    expect(pathOf('GET /api/home', { month: '2026 11' })).toBe('/api/home?month=2026+11')
  })
  it('パスの中の値が無ければ投げる', () => {
    expect(() => pathOf('GET /api/expenses/:id', {})).toThrow('id')
  })
})

describe('契約の鍵で呼ぶ', () => {
  it('メソッドは鍵から、体は JSON か FormData で送る', async () => {
    const { api, calls } = setup([json(201, { id: 1 }), json(201, { id: 2 })])
    await api.request('POST /api/item-categories', {}, { name: '紙', kind: 'variable' })
    expect(calls[0]).toMatchObject({ path: '/api/item-categories', init: { method: 'POST', body: '{"name":"紙","kind":"variable"}' } })
    const form = formBody('POST /api/receipts', { clientRequestId: 'r1', images: [] })
    await api.request('POST /api/receipts', {}, form)
    expect(calls[1]!.init.body).toBe(form)
    expect((calls[1]!.init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })
  it('GET の口は api.get で読む(体を送らず、パスの中の値を埋めて残りを問い合わせにする)', async () => {
    const { api, calls } = setup([json(200, { id: 3 }), json(200, { items: [] })])
    await api.get('GET /api/receipts/:id', { id: 3 })
    expect(calls[0]).toMatchObject({ path: '/api/receipts/3', init: { method: 'GET' } })
    expect(calls[0]!.init.body).toBeUndefined()
    await api.get('GET /api/expenses', { month: '2026-11' })
    expect(calls[1]).toMatchObject({ path: '/api/expenses?month=2026-11', init: { method: 'GET' } })
  })
})
