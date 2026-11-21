// 速さの基準(基盤 §8.3 の段 0・終わりの基準 E5。要求「開いたら前の内容がすぐ出る」)。
// 本番のビルドを手元で配信し(playwright.speed.config.ts の webServer)、ホームの口は固定の応答を 2 秒遅らせて返す(網の遅い端末を真似る)。
// 初回 = 端末に何も無い。2 回目 = 1 回目の応答を端末(IndexedDB)に残した後に開き直す。
// 合否 = 2 回目の中央値が 300 ms 未満(網の 2 秒を待たずに前の内容を出している)。作り変えの前(2026-11-21)は 179 ms
import { expect, test, type Browser } from '@playwright/test'
import { HOME_RESPONSE } from './fixtures'

const DELAY_MS = 2000
const RUNS = 5
const LIMIT_MS = 300

async function once(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await context.route('**/api/home?*', async (route) => {
    await new Promise((r) => setTimeout(r, DELAY_MS))
    await route.fulfill({ json: HOME_RESPONSE })
  })
  const page = await context.newPage()
  const measure = async () => {
    const t0 = Date.now()
    await page.goto('/', { waitUntil: 'commit' })
    await page.getByRole('link', { name: '在庫アラート' }).waitFor({ timeout: 10_000 })
    return Date.now() - t0
  }
  const first = await measure()
  await page.waitForTimeout(2500) // 応答を端末に残し終えるのを待つ
  const second = await measure()
  await context.close()
  return { first, second }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

test('2 回目に開いたとき、網を待たずに前の内容を 300 ms 未満で出す', async ({ browser }) => {
  test.setTimeout(120_000)
  const results = []
  for (let i = 0; i < RUNS; i++) results.push(await once(browser))
  const first = median(results.map((r) => r.first))
  const second = median(results.map((r) => r.second))
  console.log(`初回の中央値 ${first} ms(網の遅れ ${DELAY_MS} ms を待つ)/ 2 回目の中央値 ${second} ms`)
  expect(second).toBeLessThan(LIMIT_MS)
})
