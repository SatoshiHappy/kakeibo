// 本番のビルド: 表 K の K2 → K3 と、Service Worker が画面と /assets/* を端末に置くこと(基盤 §2.3 の 1)
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// 今の画面の箱の名前は public/sw.js の CACHE から読む(名前は sw.js の中身の hash で sw.js を変えるたびに変わるので、決め打ちしない。古い箱を読んで通らないように完全一致で開く)
const CACHE = /const CACHE = '([^']+)'/.exec(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'))![1]!

test('K2 → K3: 401 で _login=1 を付けて Service Worker を通さず読み直し、また 401 なら帯を出して止まる', async ({ page }) => {
  // 読み込みの要求を数える(framenavigated は WebKit で 1 回の読み込みに 2 回出るので使わない)
  const navigations: string[] = []
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigations.push(new URL(r.url()).pathname + new URL(r.url()).search)
  })
  await page.goto('/settings')
  // 本番のビルドの初回は Service Worker を入れながら読み直すので、帯が出るまで長めに待つ
  await expect(page.getByText('ログインを確かめられません')).toBeVisible({ timeout: 20_000 })
  expect(navigations).toContain('/settings?_login=1')
  await expect(page).toHaveURL(/\/settings$/) // 読み込んだ後に _login を消す
  // 再読み込みは 1 回だけ(続けて読み直さない)
  await page.waitForTimeout(1500)
  expect(navigations.filter((n) => n === '/settings?_login=1').length).toBe(1)
})

test('Service Worker が画面の HTML と、それが指す /assets/* を端末に置く', async ({ page }) => {
  await page.goto('/')
  // 画面は API が 401 なので K2 で読み直す。落ち着く(K3 の帯が出る)まで待ってから調べる
  await expect(page.getByText('ログインを確かめられません')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect
    .poll(async () => page.evaluate(async (name) => (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname).sort(), CACHE))
    .toEqual(expect.arrayContaining(['/', expect.stringMatching(/^\/assets\/index-.*\.js$/), expect.stringMatching(/^\/assets\/index-.*\.css$/)]))
})

test('字体は同梱して使う時に端末に置き、画面を取り直しても消さない(別のオリジンへ取りに行かない)', async ({ page }) => {
  const outside: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== new URL(page.url() || 'http://x').origin && !r.url().startsWith('data:')) outside.push(r.url())
  })
  await page.goto('/')
  await expect(page.getByText('ログインを確かめられません')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => navigator.serviceWorker.ready)
  const fonts = () => page.evaluate(async (name) => (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname).filter((p) => /\.woff2?$/.test(p)), CACHE)
  await expect.poll(async () => (await page.reload(), (await fonts()).length), { timeout: 20_000 }).toBeGreaterThan(0)
  const before = await fonts()
  // 取り直し(画面を開くたびに裏で走る)の後も残る
  await page.reload()
  await expect(page.getByText('ログインを確かめられません')).toBeVisible({ timeout: 20_000 })
  await expect.poll(fonts).toEqual(expect.arrayContaining(before))
  expect(outside.filter((u) => /fonts\.(googleapis|gstatic)\.com/.test(u))).toEqual([])
})

test('K7 で読み込み直した画面が口に通った後に頼むと、端末に置いた画面を取り直す(次にふつうに開いたときに古い版を出さない)', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('ログインを確かめられません')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => navigator.serviceWorker.ready)
  // 端末に古い版の画面が置いてある状態にする
  await page.evaluate(async (name) => (await caches.open(name)).put('/', new Response('<!doctype html><title>old</title>', { headers: { 'content-type': 'text/html' } })), CACHE)
  // 頼むのは画面(src/lib/query.ts の onReloaded)。本番のビルドの E2E では口が 401 なので、画面の代わりに頼む
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null) // 初めて開いた直後は、まだ Service Worker の下に無いことがある
  await page.evaluate(() => navigator.serviceWorker.controller!.postMessage('refresh-shell'))
  await expect
    .poll(async () => page.evaluate(async (name) => (await (await (await caches.open(name)).match('/'))?.text()) ?? '', CACHE), { timeout: 20_000 })
    .toContain('/assets/index-')
})
