// 表 K のメンテナンス(K9・K10。基盤 §3.2): 口が書き込みを止めている間(応答の見出し X-Writes-Frozen・503 writes_frozen)は、全画面の小窓で
// 「メンテナンス中」だけを出し、止めるのをやめた後の読み(K1。30 秒おきに確かめる)で閉じる。中身は外さないので入力の途中の値は残る
import { expect, test, type Page } from '@playwright/test'
import { editItem } from './expenses'

/** 口の応答に見出しを付ける(frozen() が true の間)。書く口を断るかは writes で決める */
async function freeze(page: Page, frozen: () => boolean, writes: 'pass' | 'refuse') {
  await page.route('**/api/**', async (route) => {
    if (frozen() && writes === 'refuse' && route.request().method() !== 'GET')
      return route.fulfill({ status: 503, json: { error: 'writes_frozen' }, headers: { 'x-writes-frozen': '1' } })
    const res = await route.fetch()
    await route.fulfill({ response: res, headers: { ...res.headers(), ...(frozen() ? { 'x-writes-frozen': '1' } : {}) } })
  })
}

test('K9 → K1: 止めている間は「メンテナンス中」の小窓だけを出し、やめると 30 秒以内に閉じて元の画面に戻る', async ({ page }) => {
  test.setTimeout(90_000)
  let frozen = true
  await freeze(page, () => frozen, 'pass')
  await page.goto('/settings')
  const dialog = page.getByRole('dialog', { name: 'メンテナンス中' })
  await expect(dialog).toBeVisible()
  // 利用者は閉じられない(Escape を続けて押しても = cancel を止められない閉じ方でも開き直す)。後ろの中身は操作できない
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  // 後ろの中身は操作できない(中身は inert = フォーカスも当たらない)
  const tab = page.getByRole('navigation').getByRole('link').first()
  expect(await tab.evaluate((el: HTMLElement) => (el.focus(), document.activeElement === el))).toBe(false)
  frozen = false
  await expect(dialog).toBeHidden({ timeout: 40_000 })
  await expect(page.getByRole('navigation')).toBeVisible()
  // 抜けた後は中身を操作できる(inert が外れる)
  expect(await tab.evaluate((el: HTMLElement) => (el.focus(), document.activeElement === el))).toBe(true)
  // 終わった後に届く読みを差し替えの処理に流さない(ページを閉じた後の route.fetch で落ちる)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('K10 → K1: 入力の途中で保存が 503 writes_frozen なら小窓を出し、閉じた後も入力の値が残る', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/expenses/new')
  await page.getByLabel('店').fill('メンテの店')
  await editItem(page, /^商品 1/, (sheet) => sheet.getByLabel('額', { exact: true }).fill('300'))
  let frozen = true
  await freeze(page, () => frozen, 'refuse')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'メンテナンス中' })
  await expect(dialog).toBeVisible()
  frozen = false
  await expect(dialog).toBeHidden({ timeout: 40_000 })
  // 入力の値は残る(フォーカスは中身が inert になった時に外れる = 表 K のメンテナンス)
  await expect(page.getByLabel('店')).toHaveValue('メンテの店')
  await expect(page.getByRole('button', { name: /^商品 1/ })).toContainText('¥300')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
