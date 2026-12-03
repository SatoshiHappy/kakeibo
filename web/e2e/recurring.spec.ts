// 毎月決まった支出の画面(データと照合 §4.12)。足す → 一覧に出る → 直す → 止めると消える
import { expect, test } from '@playwright/test'

test('固定費入力を足して直し、止めると一覧から消える', async ({ page }, info) => {
  const name = `E2E 家賃 ${info.project.name} ${crypto.randomUUID().slice(0, 6)}`
  await page.goto('/settings')
  await page.getByRole('link', { name: /固定費入力/ }).click()
  await expect(page.getByRole('heading', { name: '固定費入力' })).toBeVisible()

  await page.getByRole('button', { name: '固定費入力を足す' }).click()
  const dialog = page.getByRole('dialog', { name: '固定費入力を足す' })
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByLabel('額(円)').fill('101500')
  await dialog.getByLabel('商品カテゴリ').selectOption({ label: '家賃' })
  await expect(dialog.getByLabel('支払元').locator('option:checked')).toHaveText('その他の家計')
  await dialog.getByLabel('毎月の日').fill('27')
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog).toBeHidden({ timeout: 15_000 })

  const row = page.getByRole('button', { name: new RegExp(name) })
  await expect(row).toContainText('¥101,500')
  await expect(row).toContainText('27 日 · ')

  await row.click()
  const edit = page.getByRole('dialog', { name: '固定費入力を直す' })
  await edit.getByLabel('額(円)').fill('99000')
  await edit.getByRole('button', { name: '保存' }).click()
  await expect(edit).toBeHidden({ timeout: 15_000 })
  await expect(row).toContainText('¥99,000', { timeout: 15_000 })

  await row.click()
  await page.getByRole('dialog', { name: '固定費入力を直す' }).getByRole('button', { name: /止める/ }).click()
  await page.getByRole('dialog', { name: 'この固定費入力を止めますか?' }).getByRole('button', { name: '止める', exact: true }).click()
  await expect(row).toHaveCount(0, { timeout: 15_000 })
})

test('直す小窓を開いている間にほかの人が直したら、保存は断られて開き直しを知らせる(データと照合の表 VR の VR14)', async ({ page }, info) => {
  const name = `E2E 版 ${info.project.name} ${crypto.randomUUID().slice(0, 6)}`
  await page.goto('/recurring')
  await expect(page.getByRole('heading', { name: '固定費入力' })).toBeVisible()
  const origin = new URL(page.url()).origin
  const created = await page.request.post('/api/recurring', {
    headers: { origin },
    data: { clientRequestId: crypto.randomUUID(), name, itemCategoryId: 4, amount: 50000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 15, nextOn: null },
  })
  expect(created.status()).toBe(201)
  const { id } = (await created.json()) as { id: number }
  try {
    await page.reload()
    const row = page.getByRole('button', { name: new RegExp(name) })
    await row.click()
    const edit = page.getByRole('dialog', { name: '固定費入力を直す' })
    await expect(edit.getByLabel('額(円)')).toHaveValue('50000')
    // 小窓を開いたまま、ほかの人が直す
    const list = (await (await page.request.get('/api/recurring')).json()) as { items: { id: number; nextOn: string; updatedAt: string }[] }
    const item = list.items.find((i) => i.id === id)!
    const other = await page.request.put(`/api/recurring/${id}`, {
      headers: { origin },
      data: { name, itemCategoryId: 4, amount: 60000, paymentMethod: 'household_other', fromAssetId: null, dayOfMonth: 15, nextOn: item.nextOn, baseUpdatedAt: item.updatedAt },
    })
    expect(other.status()).toBe(200)
    await edit.getByLabel('額(円)').fill('55000')
    await edit.getByRole('button', { name: '保存' }).click()
    await expect(edit.getByRole('alert')).toContainText('先に直しました')
    await expect(edit).toBeVisible()
  } finally {
    await page.request.delete(`/api/recurring/${id}`, { headers: { origin } })
  }
})

test('固定費入力のシートもホームの ToDo と同じシート: つまみと題を下へ引くと閉じ、短く引くと戻る。シートの外を押すと閉じる(components/Sheet.tsx・見た目.md §5)', async ({ page }) => {
  await page.goto('/recurring')
  const sheet = page.getByRole('dialog', { name: '固定費入力を足す' })
  const head = sheet.locator('.sheet-head')
  const settle = () => sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined))
  const released = () => expect.poll(async () => (await head.count()) > 0 && (await head.evaluate((el) => el.hasPointerCapture(1)))).toBe(false)
  const pull = async (dy: number) => {
    await settle()
    const box = await head.boundingBox()
    if (!box) throw new Error('つかむ所が無い')
    await page.mouse.move(box.x + box.width / 2, box.y + 8)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + 8 + dy, { steps: 6 })
    await page.mouse.up()
    await released()
  }
  await page.getByRole('button', { name: '固定費入力を足す' }).click()
  await expect(sheet).toBeFocused()
  await pull(40)
  await expect(sheet).toBeVisible()
  await pull(150)
  await expect(sheet).toBeHidden()
  await page.getByRole('button', { name: '固定費入力を足す' }).click()
  await settle()
  const s = await sheet.boundingBox()
  if (!s) throw new Error('シートが無い')
  await page.mouse.click(s.x + s.width / 2, Math.max(2, s.y - 20))
  await expect(sheet).toBeHidden()
})
