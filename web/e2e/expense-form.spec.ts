// 確かめて保存(基盤 §6 の主な流れ「レシートを確かめて保存」・データと照合 §4.7・表 V)。
// 手元の Worker は AI の鍵を持たないので、読み取りは「読めなかった」(V3)になる。そこから手で入れて保存し、直し、消す
import { expect, test, type Page } from '@playwright/test'
import { deleteExpense, editItem } from './expenses'

async function jpeg(page: Page) {
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 200
    c.height = 300
    c.getContext('2d')!.fillRect(0, 0, 200, 300)
    return c.toDataURL('image/jpeg', 0.9)
  })
  return Buffer.from(data.split(',')[1]!, 'base64')
}

test('下書き(読めなかった)を手で入れて保存 → 支出を直す → 消すと下書きに戻る', async ({ page }, info) => {
  await page.goto('/capture')
  const origin = new URL(page.url()).origin
  const up = await page.request.post('/api/receipts', {
    headers: { origin },
    multipart: { clientRequestId: `e2e-form-${info.project.name}-${crypto.randomUUID()}`, images: { name: 'r.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page) } },
  })
  expect(up.status()).toBe(201)
  const { id: receiptId } = (await up.json()) as { id: number }
  await page.request.post(`/api/receipts/${receiptId}/read`, { headers: { origin } })
  const store = `E2E 店 ${info.project.name}`
  try {
    // V3: 読めなかった下書き
    await page.goto(`/receipts/${receiptId}`)
    await expect(page.getByText('AI を呼べませんでした。')).toBeVisible() // 手元は AI の鍵が無い(表 R の R4 の「その他」)
    await expect(page.getByRole('button', { name: '読み直す' })).toBeVisible()

    // 誤りは並べて知らせる
    await page.getByRole('button', { name: '保存', exact: true }).click()
    // 支払元は楽天カードから始まる(表 PF の脚注。AI が読めなくても)
    await expect(page.getByLabel('支払元').locator('option:checked')).toHaveText('楽天カード')
    await expect(page.getByRole('alert')).toContainText('商品 1: 額を数字で入れてください。')

    await page.getByLabel('店').fill(store)
    // ホームの E2E(今月の合計)とぶつからないよう昔の月にする
    await page.getByLabel('日付').fill('2020-02-10')
    await page.getByLabel('支払元').selectOption({ label: 'その他の家計' })
    // 商品は行を押して下から出る小窓で直し、「保存」で入れる(2026-12-03 利用者「下から出てくるあのモーダルに」)
    await editItem(page, /^商品 1/, async (sheet) => {
      await sheet.getByLabel('品名').fill('牛乳')
      await sheet.getByLabel('額', { exact: true }).fill('1,200')
      // マイナスは「− 返金」(読み上げは「返金を追加」)の行で入れる(欄は符号なしで打ち、マイナスに数える。「−」のボタンは外した)
      await expect(sheet.getByRole('button', { name: 'マイナス' })).toHaveCount(0)
      await sheet.getByLabel('商品カテゴリ').selectOption({ label: '食費' })
    })
    await page.getByRole('button', { name: '返金を追加' }).click()
    const refund = page.locator('dialog.sheet[open]')
    await refund.getByLabel('返金の額').fill('200')
    await refund.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.locator('.savebar .big')).toHaveText('¥1,000')
    // 足した返金の行を押して消す
    await page.getByRole('button', { name: /^商品 2/ }).click()
    await page.locator('dialog.sheet[open]').getByRole('button', { name: 'この商品を消す' }).click()
    await expect(page.locator('.savebar .big')).toHaveText('¥1,200')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page).toHaveURL(/\/capture$/)

    // 保存した下書きを開くと支出を直す画面へ(V4 → V6)
    await page.goto(`/receipts/${receiptId}`)
    await expect(page).toHaveURL(/\/expenses\/\d+$/)
    await expect(page.getByRole('heading', { name: '支出を直す' })).toBeVisible()
    await expect(page.getByLabel('店')).toHaveValue(store)
    await editItem(page, /^牛乳/, (sheet) => sheet.getByLabel('額', { exact: true }).fill('1500'))
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page).toHaveURL(/\/list$/)

    const r = (await (await page.request.get(`/api/receipts/${receiptId}`)).json()) as { expenseId: number }
    const e = (await (await page.request.get(`/api/expenses/${r.expenseId}`)).json()) as { amount: number; storeName: string }
    expect(e).toMatchObject({ amount: 1500, storeName: store })

    // 消すと下書きに戻る
    await page.goto(`/expenses/${r.expenseId}`)
    await page.getByRole('button', { name: '削除', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'この支出を消しますか?' })
    await expect(dialog.getByRole('button', { name: 'やめる' })).toBeFocused()
    await dialog.getByRole('button', { name: '消す' }).click()
    await expect(page).toHaveURL(/\/list$/)
    expect(((await (await page.request.get(`/api/receipts/${receiptId}`)).json()) as { expenseId: number | null }).expenseId).toBeNull()
  } finally {
    await page.request.delete(`/api/receipts/${receiptId}`, { headers: { origin } })
  }
})

test('手で入力して保存すると撮るに戻る', async ({ page }) => {
  await page.goto('/expenses/new')
  await expect(page.getByRole('heading', { name: '手で入力' })).toBeVisible()
  await page.getByLabel('日付').fill('2020-02-10')
  await page.getByLabel('支払元').selectOption({ label: 'その他の家計' })
  await editItem(page, /^商品 1/, async (sheet) => {
    await expect(sheet.getByLabel('商品カテゴリ')).toHaveValue(/\d+/) // 未分類
    await sheet.getByLabel('額', { exact: true }).fill('300')
  })
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/expenses') && r.request().method() === 'POST')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const { id } = (await (await posted).json()) as { id: number }
  await expect(page).toHaveURL(/\/capture$/)
  expect((await deleteExpense(page, id, new URL(page.url()).origin)).status()).toBe(204)
})
