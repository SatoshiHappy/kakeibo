// 撮る(基盤 §6 の主な流れ「レシートを送る」・データと照合 §2.1 の前置き)。写真から選ぶの入力に JPEG を 2 枚入れ、2 枚目を「前の続き」にして 1 枚のレシートとして送る
import { expect, test, type Page } from '@playwright/test'

/** 画面の canvas で作った JPEG(createImageBitmap で読める本物の画像) */
async function jpeg(page: Page, color: string) {
  const data = await page.evaluate(async (c) => {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 400
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 300, 400)
    return canvas.toDataURL('image/jpeg', 0.9)
  }, color)
  return Buffer.from(data.split(',')[1]!, 'base64')
}

test('並べた写真は読み込み直しても残り、「前の続き」で 1 枚のレシートにつないで送ると下書きになる', async ({ page }) => {
  await page.goto('/capture')
  const files = [
    { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#c33') },
    { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#33c') },
  ]
  await page.locator('input[type=file][multiple]').setInputFiles(files)
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(2)')
  await expect(tray.getByRole('heading')).toContainText('レシート 2 枚')

  await page.reload()
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(2)')

  await tray.getByRole('checkbox', { name: '前の続き' }).check()
  await expect(tray.getByRole('heading')).toContainText('レシート 1 枚')
  await expect(tray.getByText('レシート 1 の続き')).toBeVisible()

  const posted = page.waitForResponse((r) => r.url().endsWith('/api/receipts') && r.request().method() === 'POST')
  await tray.getByRole('button', { name: '送る(1 枚)' }).click()
  const { id } = (await (await posted).json()) as { id: number }
  try {
    await expect(tray).toBeHidden()
    const card = page.locator(`[href="/receipts/${id}"], .draft:has(img[src="/api/receipts/${id}/images/1"])`).first()
    await expect(card).toContainText('2 枚')
    const detail = (await (await page.request.get(`/api/receipts/${id}`)).json()) as { images: { stored: boolean }[] }
    expect(detail.images).toEqual([
      { position: 1, stored: true },
      { position: 2, stored: true },
    ])
  } finally {
    // 本文の無い DELETE は CSRF の検査に掛かる(基盤 §3.1)ので、画面と同じく Origin を付ける
    expect((await page.request.delete(`/api/receipts/${id}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(204)
  }
})

test('送るときに通信が 1 回失敗しても、自動で送り直して下書きになる(iOS で裏から戻した直後の失敗)', async ({ page }) => {
  await page.goto('/capture')
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#3c3') }])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
  let aborted = 0
  await page.route('**/api/receipts', async (route) => {
    if (route.request().method() === 'POST' && aborted === 0) {
      aborted += 1
      return route.abort('failed')
    }
    return route.fallback()
  })
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/receipts') && r.request().method() === 'POST')
  await tray.getByRole('button', { name: /送る/ }).click()
  const { id } = (await (await posted).json()) as { id: number }
  try {
    expect(aborted).toBe(1)
    await expect(tray).toBeHidden()
    await expect(page.getByText('通信できませんでした')).toHaveCount(0)
  } finally {
    expect((await page.request.delete(`/api/receipts/${id}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(204)
  }
})

test('送るとほかの画面に移っても裏で送り続け、送っている間は回る印を出す(データと照合 §2.1)', async ({ page }) => {
  await page.goto('/capture')
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#c3c') }])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
  // 口の応答を手で止めて、送っている途中を見る
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/api/receipts', async (route) => {
    if (route.request().method() === 'POST') await gate
    return route.fallback()
  })
  await tray.getByRole('button', { name: /送る/ }).click()
  const sending = page.getByRole('region', { name: '送っています' })
  await expect(sending.getByRole('progressbar', { name: 'レシートを送っています' })).toBeVisible()
  await expect(tray).toBeHidden()

  await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /ホーム/ }).click()
  const tabSpinner = page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('progressbar', { name: 'レシートを送っています' })
  await expect(tabSpinner).toBeVisible()
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/receipts') && r.request().method() === 'POST')
  release()
  const { id } = (await (await posted).json()) as { id: number }
  try {
    await expect(tabSpinner).toBeHidden()
    await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /撮る/ }).click()
    await expect(page.locator(`[href="/receipts/${id}"]`)).toBeVisible()
    await expect(sending).toBeHidden()
  } finally {
    expect((await page.request.delete(`/api/receipts/${id}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(204)
  }
})

test('通信できない間は送信待ちのまま止め、「今送る」で続きを送る(表 D の D2)', async ({ page }) => {
  await page.goto('/capture')
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#cc3') }])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
  const offline = (route: import('@playwright/test').Route) => (route.request().method() === 'POST' ? route.abort('failed') : route.fallback())
  await page.route('**/api/receipts', offline)
  await tray.getByRole('button', { name: /送る/ }).click()
  const waiting = page.getByRole('region', { name: '送れていません' })
  await expect(waiting).toContainText('残り 1 枚')

  // 読み込み直しても送信待ちは端末に残る(通信はまだ無い)
  await page.reload()
  await expect(waiting).toContainText('残り 1 枚')

  await page.unroute('**/api/receipts', offline)
  const posted = page.waitForResponse((r) => r.url().endsWith('/api/receipts') && r.request().method() === 'POST')
  await waiting.getByRole('button', { name: '今送る' }).click()
  const { id } = (await (await posted).json()) as { id: number }
  try {
    await expect(waiting).toBeHidden()
    await expect(page.getByRole('region', { name: '送っています' })).toBeHidden()
    await expect(page.locator(`[href="/receipts/${id}"]`)).toBeVisible()
  } finally {
    expect((await page.request.delete(`/api/receipts/${id}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(204)
  }
})

test('通信が切れている間はタブに「!」を出し、通信が戻ると押さなくても続きを送る(online のきっかけ)', async ({ page, context }) => {
  await page.goto('/capture')
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#3cc') }])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
  await context.setOffline(true)
  await tray.getByRole('button', { name: /送る/ }).click()
  const waiting = page.getByRole('region', { name: '送れていません' })
  await expect(waiting).toBeVisible()
  const tabs = page.getByRole('navigation', { name: '画面の切り替え' })
  await expect(tabs.getByLabel('送れていないレシートがあります')).toBeVisible()
  await expect(waiting).toContainText('詳しく: 通信の失敗') // 原因の手がかり(元の誤り・秒・大きさ)

  const posted = page.waitForResponse((r) => r.url().endsWith('/api/receipts') && r.request().method() === 'POST')
  await context.setOffline(false)
  const { id } = (await (await posted).json()) as { id: number }
  try {
    await expect(waiting).toBeHidden()
    await expect(tabs.getByLabel('送れていないレシートがあります')).toBeHidden()
    await expect(page.locator(`[href="/receipts/${id}"]`)).toBeVisible()
  } finally {
    expect((await page.request.delete(`/api/receipts/${id}`, { headers: { origin: new URL(page.url()).origin } })).status()).toBe(204)
  }
})

test('写真を消した変更を端末に書けなかったら「処理に時間がかかっています。」を出し、書けるようになると自動で書き直して消える(表 DW の DW2・DW1)', async ({ page }) => {
  await page.goto('/capture')
  await page.locator('input[type=file][multiple]').setInputFiles([
    { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#3c3') },
    { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#c3c') },
  ])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(2)')
  // 端末の保存(IndexedDB)が書き込みを断る状態にする(容量の不足など)
  await page.evaluate(() => {
    const w = window as unknown as { realPut: typeof IDBObjectStore.prototype.put }
    w.realPut = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('quota', 'QuotaExceededError')
    }
  })
  await tray.getByRole('button', { name: '2 枚目の写真を消す' }).click()
  const slow = page.getByRole('status').filter({ hasText: '処理に時間がかかっています。' })
  await expect(slow).toBeVisible()
  // 書けるようにすると、操作をしなくても書き直して知らせが消え、開き直しても消した写真は戻らない
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = (window as unknown as { realPut: typeof IDBObjectStore.prototype.put }).realPut
  })
  await expect(slow).toBeHidden({ timeout: 10_000 })
  await page.reload()
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
})

test('開いた時に送る前の写真の並びを読めなければ「処理に時間がかかっています。」を出し、読めるようになると自動で読み直して消える(表 DW の DW4・DW3)', async ({ page }) => {
  // 送る前の写真の並び(kakeibo-tray)の読み込みだけを断る。ほかの読み込み(端末に残した応答)は通す
  await page.addInitScript(() => {
    const w = window as unknown as { failTrayRead: boolean }
    w.failTrayRead = true
    const real = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      if (w.failTrayRead && query === 'kakeibo-tray') throw new DOMException('unavailable', 'UnknownError')
      return real.call(this, query)
    }
  })
  await page.goto('/capture')
  const slow = page.getByRole('status').filter({ hasText: '処理に時間がかかっています。' })
  await expect(slow).toBeVisible()
  await page.evaluate(() => {
    ;(window as unknown as { failTrayRead: boolean }).failTrayRead = false
  })
  await expect(slow).toBeHidden({ timeout: 10_000 })
})

test('フッターの「撮る」とホームの「レシートを撮る」は、押すとすぐカメラを開いて撮る画面へ移る。撮った写真は送る前の並びに入る', async ({ page }) => {
  await page.goto('/')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /撮る/ }).click()
  const fc = await chooser
  expect(await fc.element().getAttribute('capture')).toBe('environment')
  await expect(page).toHaveURL(/\/capture$/)
  await fc.setFiles([{ name: 'tab.jpg', mimeType: 'image/jpeg', buffer: await jpeg(page, '#c63') }])
  const tray = page.getByRole('region', { name: /送る前の写真/ })
  await expect(tray.getByRole('heading')).toContainText('送る前の写真(1)')
  // 片付け(並びから消す)。ホームのボタンも同じにカメラを開く
  await tray.getByRole('button', { name: '1 枚目の写真を消す' }).click()
  await expect(tray).toHaveCount(0)
  await page.goto('/')
  const chooser2 = page.waitForEvent('filechooser')
  await page.getByRole('link', { name: 'レシートを撮る' }).click()
  await chooser2
  await expect(page).toHaveURL(/\/capture$/)
})
