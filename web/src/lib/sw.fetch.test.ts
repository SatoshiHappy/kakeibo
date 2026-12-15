// 表 SW: public/sw.js(import できない)の読み込みの答え方。sw.js の文(Vite の ?raw)を、偽の self・caches・fetch の上で走らせて確かめる。
// キャッシュ(Cache Storage)が答えないとき、待ち続けずに網の応答を出す(2026-11-24 裏から戻すと真っ黒。基盤 §2.3 の 1)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sw from '../../public/sw.js?raw'

const ORIGIN = 'https://kakeibo.example'
const NEVER = Infinity

/** ms 後に value で終わる(0 ならすぐ、NEVER なら終わらない)。value が Error なら投げる */
const after = (ms: number, value: unknown) => () =>
  new Promise((resolve, reject) => {
    const end = () => (value instanceof Error ? reject(value) : resolve(value))
    if (ms === 0) end()
    else if (ms !== NEVER) setTimeout(end, ms)
  })

/** 網の応答の偽物。clone は写しを返し、読まれた後の clone は WebKit と同じく投げる */
function fakeResponse(name: string, o: { ok?: boolean; redirected?: boolean } = {}) {
  const r = {
    name,
    ok: o.ok ?? true,
    redirected: o.redirected ?? false,
    type: 'basic',
    bodyUsed: false,
    clone() {
      if (r.bodyUsed) throw new TypeError('body already used')
      return fakeResponse(`${name}(写し)`, o)
    },
    async text() {
      r.bodyUsed = true
      return '<script type="module" src="/assets/index-new.js"></script>'
    },
  }
  return r
}
type Fake = ReturnType<typeof fakeResponse>
const loadFailed = () => new TypeError('Load failed')

type Deps = { match: () => Promise<unknown>; fetch: () => Promise<unknown>; putMs?: number }

/** sw.js を読み込み、読み込みを 1 つ投げる関数を返す。答えない(respondWith を呼ばない)なら response は undefined */
function load(deps: Deps) {
  const listeners: Record<string, (e: unknown) => void> = {}
  const self = {
    addEventListener: (type: string, f: (e: unknown) => void) => {
      listeners[type] = f
    },
    location: { origin: ORIGIN },
  }
  const put = vi.fn((_key: unknown, res: Fake) => {
    res.bodyUsed = true
    return after(deps.putMs ?? 0, undefined)()
  })
  const cache = { keys: async () => [], addAll: async () => undefined, match: async () => undefined, put, delete: async () => true }
  const caches = { match: deps.match, open: async () => cache, keys: async () => [], delete: async () => true }
  const fetchFn = vi.fn(deps.fetch)
  new Function('self', 'caches', 'fetch', sw)(self, caches, fetchFn)
  const send = (path: string, o: { mode?: string; method?: string; origin?: string } = {}) => {
    let response: Promise<unknown> | undefined
    let done = false
    const waits: Promise<unknown>[] = []
    listeners.fetch!({
      request: { method: o.method ?? 'GET', url: (o.origin ?? ORIGIN) + path, mode: o.mode ?? 'cors' },
      respondWith: (p: Promise<unknown>) => {
        // 画面が受け取ったら体を読む(写しを先に取っていないと、置くときに投げる)
        response = p.then((r) => {
          if (r !== null && typeof r === 'object' && 'bodyUsed' in r && !(r instanceof Response)) (r as Fake).bodyUsed = true
          return r
        })
      },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    })
    void Promise.all(waits).then(() => {
      done = true
    })
    return { response, waitedOut: () => done }
  }
  return { send, put, fetchFn }
}

/** 時計を ms 進めた時点の答え。決まっていなければ 'pending'、誤りなら 'rejected' */
function watch(p: Promise<unknown> | undefined) {
  let value: unknown = 'pending'
  p?.then(
    (v) => {
      value = v
    },
    () => {
      value = 'rejected'
    },
  )
  return async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    return value
  }
}

const NAV = { mode: 'navigate' }
const JS = '/assets/index-abc.js'

describe('表 SW Service Worker の読み込みの答え方', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => vi.useRealTimers())

  it('SW1: _login の付いた画面の読み込みには答えない(網から読ませる)', () => {
    const { send } = load({ match: after(0, 'cached'), fetch: after(0, fakeResponse('網')) })
    expect(send('/settings?_login=1', NAV).response).toBeUndefined()
  })

  it('SW2: 1 秒ちょうどまでに届いたキャッシュの画面を出し、裏で網から取り直して写しを置く', async () => {
    const { send, put } = load({ match: after(1000, 'キャッシュの画面'), fetch: after(0, fakeResponse('網')) })
    const r = send('/trend', NAV)
    const at = watch(r.response)
    expect(await at(999)).toBe('pending')
    expect(await at(1)).toBe('キャッシュの画面')
    expect(put).toHaveBeenCalledWith('/', expect.objectContaining({ name: '網(写し)' }))
    expect(r.waitedOut()).toBe(true)
  })

  it('SW2: /assets/* はキャッシュの物があれば網へ行かない', async () => {
    const { send, fetchFn } = load({ match: after(0, 'キャッシュの JS'), fetch: after(0, fakeResponse('網')) })
    expect(await watch(send(JS).response)(0)).toBe('キャッシュの JS')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('SW3: キャッシュに無い・読めないなら、置き終えるのを待たずに網の応答を出す(置くのは 30 秒で打ち切る)', async () => {
    for (const match of [after(0, undefined), after(0, new Error('UnknownError'))]) {
      const network = fakeResponse('網')
      const { send, put } = load({ match, fetch: after(0, network), putMs: NEVER })
      const r = send('/', NAV)
      expect(await watch(r.response)(0)).toBe(network)
      expect(put).toHaveBeenCalledWith('/', expect.objectContaining({ name: '網(写し)' }))
      await vi.advanceTimersByTimeAsync(29_999)
      expect(r.waitedOut()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.waitedOut()).toBe(true)
      expect(console.error).toHaveBeenCalledWith('cache_store_timeout')
    }
  })

  it('SW3: 成功でない応答・置いてはいけない応答(Access のログインへの転送)も網の応答を出すが、置かない', async () => {
    for (const network of [fakeResponse('500', { ok: false }), fakeResponse('転送', { redirected: true })]) {
      const { send, put } = load({ match: after(0, undefined), fetch: after(0, network) })
      expect(await watch(send(JS).response)(0)).toBe(network)
      expect(put).not.toHaveBeenCalled()
    }
  })

  it('SW4: キャッシュに無く網が失敗したら通信の失敗(置く側は記録して終える)', async () => {
    const { send } = load({ match: after(0, undefined), fetch: after(0, loadFailed()) })
    const r = send(JS)
    expect(await watch(r.response)(0)).toBe('rejected')
    expect(r.waitedOut()).toBe(true)
  })

  it('SW3・SW7: キャッシュに無いと分かったのが 1 秒ちょうどまでなら網の応答をすぐ、1 秒を過ぎてからなら網の出してよくない応答は無いと分かった時に出す', async () => {
    const bad = fakeResponse('500', { ok: false })
    const inTime = load({ match: after(1000, undefined), fetch: after(0, bad) })
    const at = watch(inTime.send('/', NAV).response)
    expect(await at(999)).toBe('pending')
    expect(await at(1)).toBe(bad)

    const late = load({ match: after(1001, undefined), fetch: after(0, bad) })
    const at2 = watch(late.send('/', NAV).response)
    expect(await at2(1000)).toBe('pending')
    expect(await at2(1)).toBe(bad)
  })

  it('SW4・SW8: キャッシュに無いと分かったのが 1 秒ちょうどまででも、過ぎてからでも、網が失敗していれば分かった時に通信の失敗', async () => {
    for (const ms of [1000, 1001]) {
      const { send } = load({ match: after(ms, undefined), fetch: after(0, loadFailed()) })
      const at = watch(send('/', NAV).response)
      expect(await at(ms - 1)).toBe('pending')
      expect(await at(1)).toBe('rejected')
    }
  })

  it('SW6: 1 秒を過ぎて網が転送の応答(出してよくない)なら、遅れて届いたキャッシュの物を待って出す', async () => {
    const { send } = load({ match: after(1800, 'キャッシュの画面'), fetch: after(0, fakeResponse('転送', { redirected: true })) })
    const at = watch(send('/', NAV).response)
    expect(await at(1799)).toBe('pending')
    expect(await at(1)).toBe('キャッシュの画面')
  })

  it('SW5: 1 秒を過ぎたら、網の成功と遅れて届いたキャッシュの物の先に届いた方を出し、網の物は置く', async () => {
    const network = fakeResponse('網')
    const first = load({ match: after(1001, 'キャッシュの画面'), fetch: after(1500, network) })
    const nav = first.send('/', NAV)
    expect(await watch(nav.response)(1001)).toBe('キャッシュの画面')
    await vi.advanceTimersByTimeAsync(499) // 取り直しの網の応答(1.5 秒)を置く
    expect(first.put).toHaveBeenCalledWith('/', expect.objectContaining({ name: '網(写し)' }))
    expect(nav.waitedOut()).toBe(true)

    // /assets/* は網を 1 秒の上限の後に取り始める(200 ms で届く = 1.2 秒)
    const second = load({ match: after(1800, 'キャッシュの JS'), fetch: after(200, network) })
    const r = second.send(JS)
    const at = watch(r.response)
    expect(await at(1199)).toBe('pending')
    expect(await at(1)).toBe(network)
    expect(second.put).toHaveBeenCalledWith(expect.objectContaining({ url: ORIGIN + JS }), expect.objectContaining({ name: '網(写し)' }))
  })

  it('SW6: 1 秒を過ぎて網が失敗・成功でない応答なら、2 秒ちょうどまでに届いたキャッシュの物を出す', async () => {
    for (const fetch of [after(0, loadFailed()), after(0, fakeResponse('500', { ok: false }))]) {
      const { send } = load({ match: after(2000, 'キャッシュの画面'), fetch })
      const at = watch(send('/', NAV).response)
      expect(await at(1999)).toBe('pending')
      expect(await at(1)).toBe('キャッシュの画面')
    }
  })

  it('SW7: 2 秒までにキャッシュの物が届かなければ網の応答(成功はすぐ、成功でない応答は 2 秒で)', async () => {
    const ok = fakeResponse('網')
    const quick = load({ match: after(NEVER, undefined), fetch: after(200, ok) }) // /assets/* は 1 秒の後に取り始める
    expect(await watch(quick.send(JS).response)(1200)).toBe(ok)

    const bad = fakeResponse('500', { ok: false })
    const slow = load({ match: after(2001, 'キャッシュの画面'), fetch: after(0, bad) })
    const at = watch(slow.send('/', NAV).response)
    expect(await at(1999)).toBe('pending')
    expect(await at(1)).toBe(bad)
  })

  it('SW8: 2 秒までにキャッシュの物が届かず網が失敗したら、2 秒で通信の失敗(待ち続けない。無いと分かればその時)', async () => {
    const silent = load({ match: after(NEVER, undefined), fetch: after(0, loadFailed()) })
    const at = watch(silent.send('/', NAV).response)
    expect(await at(1999)).toBe('pending')
    expect(await at(1)).toBe('rejected')

    const miss = load({ match: after(1500, undefined), fetch: after(0, loadFailed()) })
    const at2 = watch(miss.send('/', NAV).response)
    expect(await at2(1499)).toBe('pending')
    expect(await at2(1)).toBe('rejected')
  })

  it('SW10: 画面の読み込みは 6 秒までに答えが決まらなければ、開き直す道の画面を出す(網が答えないまま真っ白で待たせない)', async () => {
    for (const match of [after(NEVER, undefined), after(0, undefined)]) {
      const { send } = load({ match, fetch: after(NEVER, undefined) })
      const at = watch(send('/', NAV).response)
      expect(await at(5999)).toBe('pending')
      const page = await at(1)
      expect(page).toBeInstanceOf(Response)
      const html = await (page as Response).text()
      for (const text of ['画面を開けませんでした', 'href="/"', 'href="/?_login=1"', 'sw_nav_timeout']) expect(html).toContain(text)
      expect(console.error).toHaveBeenCalledWith('nav_timeout')
    }
  })

  it('SW10: 6 秒の手前で網が答えればその応答、過ぎてからなら開き直す道の画面(遅れた網の応答は裏で置く)', async () => {
    const network = fakeResponse('網')
    const inTime = load({ match: after(0, undefined), fetch: after(5999, network) })
    expect(await watch(inTime.send('/', NAV).response)(5999)).toBe(network)

    const late = load({ match: after(0, undefined), fetch: after(6001, fakeResponse('遅れた網')) })
    const r = late.send('/', NAV)
    const at = watch(r.response)
    expect(await at(6000)).toBeInstanceOf(Response)
    await at(1)
    expect(late.put).toHaveBeenCalledWith('/', expect.objectContaining({ name: '遅れた網(写し)' }))
    expect(r.waitedOut()).toBe(true)
  })

  it('SW10: /assets/* には上限を付けない(画面が読めていれば表 BF が出す)', async () => {
    const { send } = load({ match: after(NEVER, undefined), fetch: after(NEVER, undefined) })
    expect(await watch(send(JS).response)(6001)).toBe('pending')
  })

  it('SW9: GET でない・別のオリジン・/api/*・/cdn-cgi/*・ほかのファイルには答えない', () => {
    const { send } = load({ match: after(0, 'cached'), fetch: after(0, fakeResponse('網')) })
    expect(send(JS, { method: 'POST' }).response).toBeUndefined()
    expect(send(JS, { origin: 'https://other.example' }).response).toBeUndefined()
    expect(send('/api/home', NAV).response).toBeUndefined()
    expect(send('/cdn-cgi/access/logout').response).toBeUndefined()
    expect(send('/manifest.webmanifest').response).toBeUndefined()
  })
})
