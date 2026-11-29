// 表 K のメンテナンス(K9・K10。基盤 §3.2): 口が書き込みを止めている間(応答の見出し X-Writes-Frozen)は、どの画面も「メンテナンス中」だけを出し、
// 止めるのをやめた後の読み(K1。30 秒おきに確かめる)で元の画面に戻る
import { expect, test } from '@playwright/test'

test('K9 → K1: 止めている間は「メンテナンス中」だけを出し(下のタブも出さない)、やめると 30 秒以内に元の画面に戻る', async ({ page }) => {
  test.setTimeout(90_000)
  let frozen = true
  await page.route('**/api/**', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, headers: { ...res.headers(), ...(frozen ? { 'x-writes-frozen': '1' } : {}) } })
  })
  await page.goto('/settings')
  await expect(page.getByRole('alert')).toHaveText('メンテナンス中')
  await expect(page.getByRole('navigation')).toHaveCount(0)
  frozen = false
  await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 40_000 })
  await expect(page.getByRole('navigation')).toBeVisible()
  // 終わった後に届く読みを差し替えの処理に流さない(ページを閉じた後の route.fetch で落ちる)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
