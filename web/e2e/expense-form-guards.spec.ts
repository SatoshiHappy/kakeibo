// 確かめて保存の守り(独立レビューの直し。データと照合 §4.7・表 V)
// - 保存の応答だけが落ちた後に直して押し直すと、直した内容で保存される(送り直しは reused → PUT)
// - 支出を直す画面は、端末に残った古い応答でなく、開いた後に取った値から始める
// - 手で入力している途中に読み取りが終わっても、入力を置き換えない
import { expect, test, type Page } from '@playwright/test'
import { deleteExpense } from './expenses'

const originOf = (page: Page) => new URL(page.url()).origin

test('保存の応答が届かなかった後に額を直して押し直すと、直した額で保存される', async ({ page }) => {
  await page.goto('/expenses/new')
  const item = page.getByRole('group', { name: '商品 1' })
  await page.getByLabel('日付').fill('2020-03-10')
  await page.getByLabel('支払元').selectOption({ label: 'その他の家計' })
  await item.getByLabel('額(値引のあと)').fill('300')
  // 1 回目: 口には届いて保存されるが、応答は画面に届かない
  let savedId: number | null = null
  await page.route('**/api/expenses', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const res = await route.fetch()
    savedId = ((await res.json()) as { id: number }).id
    await route.abort('failed')
  })
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('通信できませんでした')
  await page.unroute('**/api/expenses')
  expect(savedId).not.toBeNull()
  try {
    // 直して押し直す(同じ送信の ID)
    await item.getByLabel('額(値引のあと)').fill('280')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page).toHaveURL(/\/capture$/)
    const e = (await (await page.request.get(`/api/expenses/${savedId}`)).json()) as { amount: number }
    expect(e.amount).toBe(280)
  } finally {
    await deleteExpense(page, savedId!, originOf(page))
  }
})

test('支出を直す画面は、ほかの端末で直された後の保存を断り、開き直すと新しい値から始める(端末に残った古い応答を使わない)', async ({ page }) => {
  await page.goto('/list')
  const origin = originOf(page)
  const body = (baseAmount: number) => ({
    occurredOn: '2020-03-11',
    storeName: 'E2E 古い応答',
    paymentMethod: 'household_other', fromAssetId: null,
    items: [{ name: 'x', itemCategoryId: 1, taxRate: null, baseAmount, stockItemId: null, stockQuantity: null }],
    adjustments: [],
  })
  const created = await page.request.post('/api/expenses', { headers: { origin }, data: { ...body(100), clientRequestId: crypto.randomUUID(), receiptId: null } })
  const { id } = (await created.json()) as { id: number }
  try {
    await page.goto(`/expenses/${id}`)
    await expect(page.locator('.savebar .big')).toHaveText('¥100')
    // ほかの端末で直す(読んだ版を送る)
    const { updatedAt } = (await (await page.request.get(`/api/expenses/${id}`)).json()) as { updatedAt: string }
    expect((await page.request.put(`/api/expenses/${id}`, { headers: { origin }, data: { ...body(200), baseUpdatedAt: updatedAt } })).status()).toBe(200)
    // 開いたままの画面で保存すると、前の直しを消さずに断って知らせる(同時の直し)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('ほかの人(ほかの端末)がこの支出を先に直しました')
    await expect(page).toHaveURL(new RegExp(`/expenses/${id}$`))
    // 開き直す(端末には ¥100 の応答が残っている)
    await page.goto('/list')
    await page.goto(`/expenses/${id}`)
    await expect(page.locator('.savebar .big')).toHaveText('¥200')
  } finally {
    await deleteExpense(page, id, origin)
  }
})

test('手で入力している途中に読み取りが終わっても入力はそのまま。押せば AI の結果に入れ替わる', async ({ page }) => {
  await page.goto('/capture')
  // 下書きの口を差し替える: はじめは読み取り中、後で読めた
  let read = false
  const receipt = (r: boolean) => ({
    id: 999001,
    uploadedAt: '2026-11-16T00:00:00Z',
    read: r ? 'read' : 'reading',
    result: r
      ? {
          storeName: 'AI の店',
          purchasedOn: '2026-11-15',
          paymentMethod: 'household_other', fromAssetId: null,
          items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
          adjustments: [],
          printedTotal: 238,
        }
      : null,
    expenseId: null,
    images: [{ position: 1, stored: true }],
  })
  await page.route('**/api/expense-form?receipt=999001', async (route) => {
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt: receipt(read) } })
  })
  await page.route('**/api/receipts/999001/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  await page.goto('/receipts/999001')
  await page.getByRole('button', { name: '待たずに手で入力する' }).click()
  await page.getByLabel('店').fill('手で入れた店')
  // 読み取りが終わり、画面が裏で読み直す(画面に戻ったときの読み直し)
  read = true
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
  })
  const swap = page.getByRole('button', { name: 'AI の結果に入れ替える' })
  await expect(swap).toBeVisible()
  await expect(page.getByLabel('店')).toHaveValue('手で入れた店')
  await swap.click()
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
})

test('V1 「読み取った結果に戻す」: 直した入力と端末に残した入力を捨てて、AI の結果に戻す(AI は呼ばない)', async ({ page }) => {
  await page.goto('/capture')
  const receipt = {
    id: 999011,
    uploadedAt: '2026-11-16T00:00:00Z',
    read: 'read',
    result: {
      storeName: 'AI の店',
      purchasedOn: '2026-11-15',
      paymentMethod: 'household_other',
      fromAssetId: null,
      items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
      adjustments: [],
      printedTotal: 238,
    },
    expenseId: null,
    images: [{ position: 1, stored: true }],
  }
  // 1 回だけ 401 を返す(表 K の K2 = 入力を端末に残してから読み込み直す)
  let unauthorized = false
  await page.route('**/api/expense-form?receipt=999011', async (route) => {
    if (unauthorized) {
      unauthorized = false
      return route.fulfill({ status: 401, json: { error: 'unauthenticated' } })
    }
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt } })
  })
  await page.route('**/api/receipts/999011/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  const reads: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/receipts/999011/read')) reads.push(r.url())
  })
  await page.goto('/receipts/999011')
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await page.getByLabel('店').fill('直した店')
  await page.getByRole('button', { name: '商品を足す' }).click()
  await expect(page.getByRole('heading', { name: /^商品\(2\)/ })).toBeVisible()
  // 直した入力が端末に残った状態を作る: 読み込みが 401 → 入力を残して読み込み直す → 残した入力から始める
  unauthorized = true
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByText('前に入れていた内容を戻しました。')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  await expect(page.getByRole('heading', { name: /^商品\(2\)/ })).toBeVisible()
  // 押した後は口に頼まない(AI を呼ばない・読み込み直さない。入れ直した入力が写真を描き直すのは除く)
  const asked: string[] = []
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (path.startsWith('/api/') && !path.includes('/images/')) asked.push(`${r.method()} ${path}`)
  })
  await page.getByRole('button', { name: '読み取った結果に戻す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await expect(page.getByRole('heading', { name: /^商品\(1\)/ })).toBeVisible()
  expect(asked).toEqual([])
  await expect(page.getByText('前に入れていた内容を戻しました。')).toHaveCount(0)
  // 端末に残した入力も裏で消える(消え終わるのを待ってから開き直す。開き直しても直した店に戻らない)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            const open = indexedDB.open('keyval-store')
            open.onsuccess = () => {
              const get = open.result.transaction('keyval').objectStore('keyval').get('kakeibo-form:receipt-999011')
              get.onsuccess = () => resolve(get.result === undefined)
            }
          }),
      ),
    )
    .toBe(true)
  // 消し終えるまでの間も口に頼んでいない。消せたので知らせは出ない
  expect(asked).toEqual([])
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.reload()
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await expect(page.getByText('前に入れていた内容を戻しました。')).toHaveCount(0)
  expect(reads).toEqual([])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('V1 「読み取った結果に戻す」で端末の入力を消せなかったら、AI の結果に戻したうえで、前の入力が戻りうることを知らせる', async ({ page }) => {
  // この画面の下書きの削除だけを落とす(idb-keyval の del は IDBObjectStore の delete を使う。ほかの鍵はそのまま消す)
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (key === 'kakeibo-form:receipt-999012') throw new DOMException('fail', 'UnknownError')
      return original.call(this, key)
    }
  })
  await page.goto('/capture')
  const receipt = {
    id: 999012,
    uploadedAt: '2026-11-16T00:00:00Z',
    read: 'read',
    result: {
      storeName: 'AI の店',
      purchasedOn: '2026-11-15',
      paymentMethod: 'household_other',
      fromAssetId: null,
      items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
      adjustments: [],
      printedTotal: 238,
    },
    expenseId: null,
    images: [{ position: 1, stored: true }],
  }
  await page.route('**/api/expense-form?receipt=999012', async (route) => {
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt } })
  })
  await page.route('**/api/receipts/999012/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  await page.goto('/receipts/999012')
  await page.getByLabel('店').fill('直した店')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: '読み取った結果に戻す' }).click()
  await expect(page.getByRole('alert')).toHaveText('端末に残した前の入力を消せませんでした。保存せずに閉じると、次に開いたとき前の入力が戻ることがあります。')
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  // もう一度押せる
  await expect(page.getByRole('button', { name: '読み取った結果に戻す' })).toBeEnabled()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
