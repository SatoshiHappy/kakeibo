// 本番のビルド: 画面を描けないまま 6 秒たったら、開き直す道と誤りの名前を出す(基盤 表 BF。index.html の小さな script)。
// 2026-11-26 ホーム画面のアプリが真っ黒のまま開かなかった(地の色だけ = HTML と CSS は読めたが画面を描けていない)
import { expect, test } from '@playwright/test'
import { HOME_RESPONSE } from '../e2e-shared/home-response'

test('BF1 画面を描いた印が無い(プログラムを読めない)→ 6 秒の後に「開き直す」「ログインし直す」と誤りの名前を見える所に出す', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.route('**/assets/*.js', (route) => route.abort())
  // 出た時刻を画面の中の時計(読み込みの始めから)で記録する(テストの側の待ちは並べて走らせると遅れるので使わない)
  await context.addInitScript(() => {
    new MutationObserver(() => {
      const b = document.getElementById('boot-failed')
      const w = window as unknown as { shownAt?: number }
      if (b && !b.hidden && w.shownAt === undefined) w.shownAt = performance.now()
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] })
  })
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'commit' })
  const failed = page.getByRole('alert')
  await expect(page.locator('#boot-failed:not([hidden])')).toBeVisible({ timeout: 10_000 })
  await expect(failed).toContainText('画面を開けませんでした')
  // 境目の 6 秒より前には出さず、過ぎてすぐ(0.8 秒まで)に出す
  const shownAt = await page.evaluate(() => (window as unknown as { shownAt: number }).shownAt)
  expect(shownAt).toBeGreaterThanOrEqual(6000)
  expect(shownAt).toBeLessThan(6800)
  await expect(page.locator('#boot-error')).toContainText(/load_failed \/assets\/.+\.js/)
  // 空の画面の箱(高さいっぱい)の下に隠れず、見える所に出す
  await expect(failed).toBeInViewport()
  for (const [name, href] of [
    ['開き直す', '/'],
    ['ログインし直す', '/?_login=1'],
  ] as const) {
    const link = failed.getByRole('link', { name })
    await expect(link).toHaveAttribute('href', href)
    await expect(link).toBeInViewport()
    const box = (await link.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  }
  await context.close()
})

test('BF2 画面を描いた → 6 秒を過ぎても出さない', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.route('**/api/home?*', (route) => route.fulfill({ json: HOME_RESPONSE }))
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:4173/')
  await expect(page.getByText(HOME_RESPONSE.itemCategories[0]!.name, { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(6500)
  await expect(page.locator('#boot-failed')).toBeHidden()
  await context.close()
})

test('BF2 出した後に画面を描いた(遅れて読めた)→ 隠す', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.route('**/api/home?*', (route) => route.fulfill({ json: HOME_RESPONSE }))
  await context.route('**/assets/*.js', async (route) => {
    await new Promise((r) => setTimeout(r, 8000))
    await route.continue()
  })
  const page = await context.newPage()
  // load は遅らせたプログラムを待つので、読み込みが始まった所で戻る
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'commit' })
  await expect(page.locator('#boot-failed:not([hidden])')).toBeVisible({ timeout: 7500 })
  await expect(page.locator('#boot-failed')).toContainText('画面を開けませんでした')
  await expect(page.getByText(HOME_RESPONSE.itemCategories[0]!.name, { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('#boot-failed')).toBeHidden()
  await context.close()
})

test('BF3 描いた後に画面が空になった(描く途中の誤りで外れた)→ 出す', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await context.route('**/api/home?*', (route) => route.fulfill({ json: HOME_RESPONSE }))
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:4173/')
  await expect(page.getByText(HOME_RESPONSE.itemCategories[0]!.name, { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(6500)
  await expect(page.locator('#boot-failed')).toBeHidden()
  // React が誤りで木を外したのと同じ(画面の箱が空になる)
  await page.evaluate(() => document.getElementById('root')!.replaceChildren())
  await expect(page.locator('#boot-failed:not([hidden])')).toBeVisible({ timeout: 2500 })
  await expect(page.locator('#boot-failed')).toContainText('画面を開けませんでした')
  await expect(page.getByRole('alert')).toBeInViewport()
  await context.close()
})

test('BF4 画面の部品が描く途中に投げた → 誤りの画面に同じ文・2 つの道・誤りの名前を出す(既定の誤りの画面を出さない)', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  // ホームが読めない形の応答(画面の部品が描く途中に投げる)
  await context.route('**/api/home?*', (route) => route.fulfill({ json: {} }))
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:4173/')
  const failed = page.locator('#root').getByRole('alert')
  await expect(failed).toContainText('画面を開けませんでした', { timeout: 10_000 })
  await expect(failed.getByRole('link', { name: '開き直す' })).toHaveAttribute('href', '/')
  await expect(failed.getByRole('link', { name: 'ログインし直す' })).toHaveAttribute('href', '/?_login=1')
  await expect(failed).toContainText(/TypeError/)
  await expect(page.getByText('Unexpected Application Error')).toHaveCount(0)
  // index.html の守りは重ねない
  await page.waitForTimeout(6500)
  await expect(page.locator('#boot-failed')).toBeHidden()
  await context.close()
})

test('BF5 画面の JS が動かない(script も止まった)→ CSS だけで 6 秒の後に「開き直す」と誤りの名前 script_stopped を出す', async ({ browser }) => {
  // 2026-12-15 裏から戻したアプリが、守りも出さずに真っ白のまま止まった(JS が止まると 6 秒の判定の script も動かない)
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false })
  const page = await context.newPage()
  const started = Date.now()
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'commit' })
  const failed = page.locator('#boot-failed')
  await page.waitForTimeout(5000)
  await expect(failed).toBeHidden()
  await expect(failed).toBeVisible({ timeout: 3000 })
  expect(Date.now() - started).toBeGreaterThanOrEqual(6000)
  await expect(failed).toContainText('画面を開けませんでした')
  await expect(page.locator('#boot-error')).toHaveText('script_stopped')
  await expect(failed).toBeInViewport()
  await expect(failed.getByRole('link', { name: '開き直す' })).toHaveAttribute('href', '/')
  await context.close()
})
