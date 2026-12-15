// Service Worker。正本: docs/設計/基盤.md §2.3 の 1(画面のファイルを端末に置く)・表 SW(読み込みの答え方)・§7(通知を受け取る)
// 本番のビルドだけで登録する(src/main.tsx)。CACHE の名前は、この名前を除いた sw.js の sha256 の頭 12 字(中身を変えたら名前も変わり、古いキャッシュは activate で消す。
// 違えば test/version-hash.test.ts が落ちて入れる値を出す)
const CACHE = 'kakeibo-shell-de4ae1a5700e'
const SHELL = '/' // 画面(SPA の HTML)は 1 つなので、この鍵に置く

/**
 * キャッシュ(Cache Storage)から読むのを待つ上限(表 SW)。WebKit のキャッシュは、裏から戻した後などに答えないことがあり、
 * 待ち続けると画面を読み込めず真っ黒のまま止まる(2026-11-24。画面の IndexedDB が答えなかった 11-20 と同じ)。
 * 上限を過ぎたら網から取り、遅れて届くキャッシュの物もさらに同じ長さだけ待つ(SW5〜SW8)
 */
const CACHE_WAIT_MS = 1000
/** キャッシュに置き終えるのを待つ上限。答えないキャッシュに書くと終わらず、Service Worker を入れ終えられない(install の waitUntil) */
const STORE_WAIT_MS = 30_000
/**
 * 画面の読み込みに答えるまでの上限(表 SW の SW10)。過ぎたら「画面を開けませんでした」と開き直す道の小さな画面を出す(画面の表 BF と同じ文)。
 * 裏から戻したアプリが、誤りの画面も出さずに真っ白のまま止まった(2026-12-15。キャッシュは 2 秒で諦めるが、網は答えるまで待っていた)
 */
const NAV_WAIT_MS = 6000
const TIMED_OUT = Symbol('timed_out')

/** p が ms までに終わらなければ TIMED_OUT で終える(p のその後の結果は使わない) */
function within(p, ms) {
  let timer
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** 失敗を記録する(Service Worker の記録。中身は出さず誤りの名前だけ) */
function logFailure(what, e) {
  console.error(what, e instanceof Error ? e.name : 'unknown')
}

/** 上限を過ぎたことを記録する */
function logTimeout(what) {
  console.error(what)
}

// 入れた時点で画面を 1 回取りに行って置く(初めて開いた直後から、網が無くても開けるように)。
// 置けなくても(Access のログインへの転送・通信の失敗・キャッシュが答えない)入れることは止めない。次に開いたときに置く
self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(fromNetwork(new Request(SHELL), storeShell).stored)
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

/** 出してよい応答(キャッシュに置く・遅れたキャッシュの物に勝つ): 成功・転送なし・同じオリジン(Access のログイン画面を出さない・置かない) */
const storable = (res) => res.ok && !res.redirected && res.type === 'basic'

const assetUrls = (text, pattern) => [...text.matchAll(pattern)].map((m) => new URL(m[1], self.location.origin).href)

/**
 * 網から取り、出してよい応答なら store で置く。res = 網の応答。stored = 置き終える(失敗・上限は記録して終える = waitUntil に渡す)。
 * 写しは、応答を誰かに渡す前に同じ then の中で取る(画面が体を読んだ後の clone は投げる)
 */
function fromNetwork(request, store) {
  const got = fetch(request).then((r) => {
    if (!storable(r)) return [r, undefined]
    const copy = r.clone()
    // store が投げても網の応答は画面へ渡す(置く側の失敗は storeWithin が記録する)
    return [r, storeWithin(Promise.resolve().then(() => store(copy)))]
  })
  const res = got.then(([r]) => r)
  // 失敗は下の stored が記録する。res を受けるのは後(キャッシュの上限の後)になりうるので、受け手が付くまでの誤りを捕まえていない扱いにしない
  res.catch(() => undefined)
  const stored = got.then(
    ([, s]) => s,
    (e) => logFailure('network_failed', e),
  )
  return { res, stored }
}

/** 置き終えるのを STORE_WAIT_MS まで待つ。失敗・上限は記録する */
function storeWithin(p) {
  return within(p, STORE_WAIT_MS).then(
    (v) => {
      if (v === TIMED_OUT) logTimeout('cache_store_timeout')
    },
    (e) => logFailure('cache_store_failed', e),
  )
}

/**
 * 表 SW の SW2〜SW8: キャッシュの key の物を先に出す。start は網から取り始める関数(fromNetwork の形)。
 * 網から取るのは、refresh(画面の読み込み = キャッシュの画面を出すときも裏で取り直す)ならいつも、ほかはキャッシュの物を出さないときだけ。
 * response = 答え(網の失敗で終わるときは誤りで終え、ブラウザが通信の失敗を出す)。done = 網から取った物を置き終える(waitUntil に渡す)
 */
function cacheFirst(key, start, { refresh = false } = {}) {
  let network
  const net = () => (network ??= start())
  if (refresh) net()
  const read = caches.match(key).catch((e) => {
    logFailure('cache_read_failed', e)
    return undefined
  })
  const response = within(read, CACHE_WAIT_MS).then((first) => {
    if (first === TIMED_OUT) return afterTimeout(read, net().res) // SW5〜SW8
    return first ?? net().res // SW2・SW3・SW4
  })
  const settled = () => network?.stored
  return { response, done: response.then(settled, settled) }
}

/**
 * SW5〜SW8: キャッシュが上限までに答えなかった。網の出してよい応答と、さらに CACHE_WAIT_MS までに届いたキャッシュの物の先の方。
 * どちらも無ければ網の答え(出してよくない応答はそのまま、失敗は誤り)
 */
async function afterTimeout(read, res) {
  logTimeout('cache_timeout')
  const hit = within(read, CACHE_WAIT_MS).then((c) => (c === undefined || c === TIMED_OUT ? Promise.reject(new Error('cache_miss')) : c))
  const success = res.then((r) => (storable(r) ? r : Promise.reject(new Error('not_storable'))))
  try {
    return await Promise.any([success, hit])
  } catch {
    return res
  }
}

/** 取った画面の HTML を置き、それが指す /assets/* もそろえる(使わなくなった古い版は消す)。
 * CSS が指す字体(/assets/*.woff2 など)は使う時に置くので先には取らないが、今の CSS が指すものは消さない */
async function storeShell(res) {
  const html = await res.clone().text()
  const assets = new Set(assetUrls(html, /(?:src|href)="(\/assets\/[^"]+)"/g))
  const cache = await caches.open(CACHE)
  const held = new Set((await cache.keys()).map((r) => r.url))
  await cache.addAll([...assets].filter((a) => !held.has(a)))
  const keep = new Set(assets)
  for (const url of assets) {
    if (!url.endsWith('.css')) continue
    const css = await cache.match(url)
    if (css) for (const u of assetUrls(await css.text(), /url\((\/assets\/[^)]+)\)/g)) keep.add(u)
  }
  // HTML は assets がそろってから置く(半端な版を出さない)
  await cache.put(SHELL, res)
  for (const url of held) if (new URL(url).pathname.startsWith('/assets/') && !keep.has(url)) await cache.delete(url)
}

/** SW10 の答え: 画面の表 BF と同じ文と 2 つの道。誤りの名前 sw_nav_timeout は、止まったのが Service Worker の待ちだと分ける手がかり */
function waitedOutPage() {
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light"><title>家計簿</title>
<style>body{margin:0;padding:calc(env(safe-area-inset-top,0px) + 24px) 16px 24px;font:16px system-ui,sans-serif;background:Canvas;color:CanvasText}a{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;margin:0 0 12px;border:1px solid;border-radius:999px;color:inherit;text-decoration:none;font-weight:600}small{display:block;font-size:12px}</style></head>
<body role="alert"><p>画面を開けませんでした。</p><p><a href="/">開き直す</a></p><p><a href="/?_login=1">ログインし直す</a></p><small>sw_nav_timeout</small></body></html>`
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" },
  })
}

const storeAsset = (request) => (res) => caches.open(CACHE).then((cache) => cache.put(request, res))

self.addEventListener('fetch', (event) => {
  const req = event.request
  // SW9: 画面のファイル(同じオリジンの GET)だけを答える。API は TanStack Query が端末に残す。Access の口は通さない
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) return

  if (req.mode === 'navigate') {
    // SW1: ログイン・新しい版のための読み込み(表 K の K2・K7)は網から(古い画面を出し続けてログインし直せなくなる・古い版に戻るのを防ぐ)。
    // キャッシュの画面は、読み込んだ画面が口に通った後に頼む(下の message。ログインの往復と並べて取りに行かない)
    if (url.searchParams.has('_login')) return
    // SW2〜SW8: キャッシュの画面を先に出し、裏で網から取り直す。網の応答を出すときは、置き終えるのを待たない
    // (その画面の /assets/* は置き終える前に別に網から取りうる。初めて開いたときかキャッシュが答えないときだけの代償)
    const { response, done } = cacheFirst(SHELL, () => fromNetwork(req, storeShell), { refresh: true })
    // SW10: 上限までに答えが決まらなければ、真っ白のまま待たせずに開き直す道を出す(網の応答は裏で置き続ける = done)
    event.respondWith(
      within(response, NAV_WAIT_MS).then((r) => {
        if (r !== TIMED_OUT) return r
        logTimeout('nav_timeout')
        return waitedOutPage()
      }),
    )
    event.waitUntil(done)
    return
  }

  if (url.pathname.startsWith('/assets/')) {
    // SW2〜SW8: 名前に版の印が付くので、キャッシュの物をそのまま使う。無ければ網から取って裏で置く
    const { response, done } = cacheFirst(req, () => fromNetwork(req, storeAsset(req)))
    event.respondWith(response)
    event.waitUntil(done)
  }
  // SW9: ほかの同じオリジンのファイル(/sw.js・manifest など)は答えない
})

// 表 K の K7 で新しい版を読み込んだ画面が、口に通った後に頼む: キャッシュの画面を取り直す(次にふつうに開いたときに古い版を出さない)
self.addEventListener('message', (event) => {
  if (event.data === 'refresh-shell') event.waitUntil(fromNetwork(new Request(SHELL), storeShell).stored)
})

// 通知(ToDo の通知 = データと照合 §4.18 の送り方。中身は worker/notify.ts の data)
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = {}
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? '家計簿', {
      body: data.body ?? '',
      data: { url: data.url ?? '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  // 通知から開いた印(基盤 表 O の O2。最初の読み込みでもホームへ戻さない)
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin)
  url.searchParams.set('launch', 'notify')
  const target = url.href
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clientList) => {
      // 開いているアプリがあれば前に出して移る(移れなければ新しく開く)。無ければ開く(MDN の notificationclick の形)
      for (const client of clientList) {
        if ('focus' in client) {
          return client
            .focus()
            .then((c) => c.navigate(target))
            .catch(() => self.clients.openWindow(target))
        }
      }
      return self.clients.openWindow(target)
    }),
  )
})
