// 表 K の K7 → K8: 口の版が違う(409 contract_mismatch)なら 1 回だけ網から読み直し、また違えば帯を出して止まる(基盤 §3.2)
import { expect, test } from '@playwright/test'

test('K7 → K8: 409 contract_mismatch で _login=1 を付けて 1 回だけ読み直し、また違えば「新しい版を読み込めません」で止まる。押すともう 1 回読み直す', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 409, json: { error: 'contract_mismatch' } }))
  const navigations: string[] = []
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) navigations.push(new URL(r.url()).pathname + new URL(r.url()).search)
  })
  await page.goto('/settings')
  await expect(page.getByText('新しい版を読み込めません')).toBeVisible({ timeout: 20_000 })
  expect(navigations.filter((n) => n === '/settings?_login=1').length).toBe(1)
  await page.waitForTimeout(1500)
  expect(navigations.filter((n) => n === '/settings?_login=1').length).toBe(1)

  await page.getByRole('button', { name: '読み込み直す' }).click()
  await expect.poll(() => navigations.filter((n) => n === '/settings?_login=1').length).toBe(2)
  await expect(page.getByText('新しい版を読み込めません')).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(1500)
  expect(navigations.filter((n) => n === '/settings?_login=1').length).toBe(3)
})
