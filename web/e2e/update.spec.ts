// 表 K の K7 → K8: 口の版が違う(409 contract_mismatch)なら 1 回だけ網から読み直し、また違えば帯を出して止まる(基盤 §3.2)
import { expect, test } from '@playwright/test'

test('K7 → K8: 409 contract_mismatch で _login=1 を付けて 1 回だけ読み直し、また違えば「新しい版を読み込めません」で止まる。押すと 1 回だけ読み直す', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 409, json: { error: 'contract_mismatch' } }))
  const navigations: string[] = []
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigations.push(new URL(r.url()).pathname + new URL(r.url()).search)
  })
  const count = () => navigations.filter((n) => n === '/settings?_login=1').length
  await page.goto('/settings')
  await expect.poll(count, { timeout: 20_000 }).toBe(1)
  await expect(page.getByText('新しい版を読み込めません')).toBeVisible({ timeout: 20_000 })
  // 押すと 1 回だけ読み込み直し(版の印を付けたまま)、また違えば帯に戻る
  await page.getByRole('button', { name: '読み込み直す' }).click()
  await expect.poll(count, { timeout: 20_000 }).toBe(2)
  await expect(page.getByText('新しい版を読み込めません')).toBeVisible({ timeout: 20_000 })
  // 続けて読み込み直さない(印があれば K8 で止まる。時間を置いても増えない)
  await page.waitForTimeout(1500)
  expect(count()).toBe(2)
})
