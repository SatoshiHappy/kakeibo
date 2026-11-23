// 本番のビルド: 端末の応答を戻し終えてから画面を描く(基盤 §2.3)。IndexedDB が答えない端末でも白いまま止まらない
import { expect, test } from '@playwright/test'
import { HOME_RESPONSE } from '../e2e-shared/home-response'

test('IndexedDB が答えない端末でも、待つ上限の後に網の応答で画面を出す', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  // indexedDB.open が何も返さない(成功も失敗も呼ばない)端末を真似る
  await context.addInitScript(() => {
    indexedDB.open = () => ({}) as IDBOpenDBRequest
  })
  // 本番のビルドには開発用のログインが無いので、ホームの口は手元の応答で返す
  await context.route('**/api/home?*', (route) => route.fulfill({ json: HOME_RESPONSE }))
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:4173/')
  // 待つ間は回る印を出す(白いまま止めない)。その後、上限で打ち切って網の応答で出す
  await expect(page.getByRole('progressbar', { name: '読み込み中' })).toBeVisible({ timeout: 1500 })
  await expect(page.getByText(HOME_RESPONSE.itemCategories[0]!.name, { exact: true }).first()).toBeVisible({ timeout: 5000 })
  await context.close()
})
