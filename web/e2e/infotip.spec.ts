// i のボタンの説明(components/InfoTip.tsx。2026-11-20 ユーザー指示: 操作の説明は常に出さず i にしまう)。データは書かない
import { expect, test } from '@playwright/test'

test('一覧の印の見方は i を押すまで出さず、押すと出て、外を押すと閉じる', async ({ page }) => {
  await page.goto('/list')
  const tip = page.getByRole('note', { name: '印の見方' })
  await expect(tip).toBeHidden()
  await page.getByRole('button', { name: '印の見方' }).click()
  await expect(tip).toBeVisible()
  await expect(tip.getByText('明細と一致')).toBeVisible()
  // 説明は画面の幅に収まる(横にはみ出さない)
  const box = (await tip.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.getByRole('heading', { level: 1 }).click()
  await expect(tip).toBeHidden()
})

test('明細の取り込みの CSV の出し方は i にしまい、押すと手順が出る', async ({ page }) => {
  await page.goto('/import')
  await expect(page.getByText('「ご利用明細」を開く', { exact: false })).toBeHidden()
  await page.getByRole('button', { name: 'CSV の出し方' }).click()
  await expect(page.getByText('「ご利用明細」を開く', { exact: false })).toBeVisible()
})

test('小窓の中の i を開いて Esc を押すと、説明だけ閉じ、小窓と入力は残る', async ({ page }) => {
  await page.goto('/prefs')
  await page.getByRole('button', { name: '商品カテゴリを追加' }).click()
  const dialog = page.getByRole('dialog', { name: '商品カテゴリを追加する' })
  await dialog.getByLabel('名前').fill('説明の試し')
  await dialog.getByRole('button', { name: '繰り越すの説明' }).click()
  const tip = page.getByRole('note', { name: '繰り越すの説明' })
  await expect(tip).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('名前')).toHaveValue('説明の試し')
  // Safari は押したボタンに focus を移さず、Esc は入力欄に届く。そのときも説明だけ閉じる
  await dialog.getByRole('button', { name: '繰り越すの説明' }).click()
  await expect(tip).toBeVisible()
  await dialog.getByLabel('名前').focus()
  await expect(tip).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('名前')).toHaveValue('説明の試し')
  // 説明が閉じた後の Esc はいつもどおり小窓を閉じる
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})
