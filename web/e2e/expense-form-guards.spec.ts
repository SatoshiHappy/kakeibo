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
  await item.getByLabel('額', { exact: true }).fill('300')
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
    await item.getByLabel('額', { exact: true }).fill('280')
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
    items: [{ name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount }],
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
          items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, burden: 'household', burdenUserId: null }],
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

/** 読めたレシート(AI の結果は「AI の店」・牛乳 238 円の 1 行) */
const readReceipt = (id: number, expenseId: number | null) => ({
  id,
  uploadedAt: '2026-11-16T00:00:00Z',
  read: 'read',
  errorKind: null,
  result: {
    storeName: 'AI の店',
    purchasedOn: '2026-11-15',
    // 画面で選ぶ支払元(その他の家計)と違う決済方法を読んだことにする(戻しても支払元が変わらないことを見分ける)
    paymentMethod: 'rakuten_card',
    fromAssetId: null,
    items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, burden: 'household', burdenUserId: null }],
    adjustments: [],
    printedTotal: 238,
  },
  expenseId,
  images: [{ position: 1, stored: true }],
})

/** 押した後に口へ頼んだもの(入力を変えた後に写真を描き直すのは除く) */
function recordApi(page: Page) {
  const asked: string[] = []
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (path.startsWith('/api/') && !path.includes('/images/')) asked.push(`${r.method()} ${path}`)
  })
  return asked
}

test('RB1 確かめて保存(V1)の「自動読み取り結果に戻す」: 店・日付・商品・値引き外税を AI の結果に戻し、支払元は今のまま(AI は呼ばない)', async ({ page }) => {
  await page.goto('/capture')
  await page.route('**/api/expense-form?receipt=999011', async (route) => {
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt: readReceipt(999011, null) } })
  })
  await page.route('**/api/receipts/999011/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  await page.goto('/receipts/999011')
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await page.getByLabel('店').fill('直した店')
  await page.getByLabel('日付').fill('2020-01-02')
  await page.getByLabel('支払元').selectOption({ label: 'その他の家計' })
  await page.getByRole('button', { name: '商品を追加' }).click()
  await expect(page.getByRole('heading', { name: /^商品\(2\)/ })).toBeVisible()
  const asked = recordApi(page)
  await page.getByRole('button', { name: '自動読み取り結果に戻す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await expect(page.getByLabel('日付')).toHaveValue('2026-11-15')
  await expect(page.getByRole('heading', { name: /^商品\(1\)/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^牛乳/ })).toBeVisible()
  await expect(page.getByLabel('支払元').locator('option:checked')).toHaveText('その他の家計')
  expect(asked).toEqual([])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RB1 端末に残した入力から始めていても、「自動読み取り結果に戻す」で AI の結果に戻し、「前に入れていた内容を戻しました」を消す', async ({ page }) => {
  await page.goto('/capture')
  // 1 回だけ 401 を返す(表 K の K2 = 入力を端末に残してから読み込み直す)
  let unauthorized = false
  await page.route('**/api/expense-form?receipt=999015', async (route) => {
    if (unauthorized) {
      unauthorized = false
      return route.fulfill({ status: 401, json: { error: 'unauthenticated' } })
    }
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt: readReceipt(999015, null) } })
  })
  await page.route('**/api/receipts/999015/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  await page.goto('/receipts/999015')
  await page.getByLabel('店').fill('直した店')
  unauthorized = true
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByText('前に入れていた内容を戻しました。')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  await page.getByRole('button', { name: '自動読み取り結果に戻す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await expect(page.getByText('前に入れていた内容を戻しました。')).toHaveCount(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RB2 支出を直す(V6)で読めたレシートがあれば「自動読み取り結果に戻す」で AI の結果に戻し、保存すると支出に入る', async ({ page }) => {
  await page.goto('/list')
  const origin = originOf(page)
  const created = await page.request.post('/api/expenses', {
    headers: { origin },
    data: {
      occurredOn: '2020-03-12',
      storeName: 'E2E 直した店',
      paymentMethod: 'household_other',
      fromAssetId: null,
      items: [{ name: '直した品', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 99 }],
      adjustments: [],
      clientRequestId: crypto.randomUUID(),
      receiptId: null,
    },
  })
  const { id } = (await created.json()) as { id: number }
  try {
    // 支出を直す画面の応答に、読めたレシートを付ける(画面が見るのは応答のレシートだけ)
    await page.route(`**/api/expense-form?expense=${id}`, async (route) => {
      const real = (await (await route.fetch()).json()) as Record<string, unknown>
      await route.fulfill({ json: { ...real, receipt: readReceipt(999013, id) } })
    })
    await page.route('**/api/receipts/999013/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
    await page.goto(`/expenses/${id}`)
    await expect(page.getByLabel('店')).toHaveValue('E2E 直した店')
    // 置き場は「削除」の下
    const del = await page.getByRole('button', { name: '削除', exact: true }).boundingBox()
    const reset = await page.getByRole('button', { name: '自動読み取り結果に戻す' }).boundingBox()
    expect(reset && del && reset.y > del.y + del.height).toBe(true)
    await page.getByRole('button', { name: '自動読み取り結果に戻す' }).click()
    await expect(page.getByLabel('店')).toHaveValue('AI の店')
    await expect(page.getByRole('button', { name: /^牛乳/ })).toBeVisible()
    await expect(page.getByLabel('支払元').locator('option:checked')).toHaveText('その他の家計')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page).toHaveURL(/\/list$/)
    const e = (await (await page.request.get(`/api/expenses/${id}`)).json()) as { storeName: string; occurredOn: string; amount: number; paymentMethod: string }
    expect(e).toMatchObject({ storeName: 'AI の店', occurredOn: '2026-11-15', amount: 238, paymentMethod: 'household_other' })
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await deleteExpense(page, id, origin)
  }
})

test('RB3 支出を直す(V6)でレシートが無い・読めなかったなら「自動読み取り結果に戻す」を出さない', async ({ page }) => {
  await page.goto('/list')
  const origin = originOf(page)
  const created = await page.request.post('/api/expenses', {
    headers: { origin },
    data: {
      occurredOn: '2020-03-13',
      storeName: 'E2E レシート無し',
      paymentMethod: 'household_other',
      fromAssetId: null,
      items: [{ name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 10 }],
      adjustments: [],
      clientRequestId: crypto.randomUUID(),
      receiptId: null,
    },
  })
  const { id } = (await created.json()) as { id: number }
  try {
    await page.goto(`/expenses/${id}`)
    await expect(page.getByLabel('店')).toHaveValue('E2E レシート無し')
    await expect(page.getByRole('button', { name: '自動読み取り結果に戻す' })).toHaveCount(0)
    // 読めなかったレシートがある
    await page.route(`**/api/expense-form?expense=${id}`, async (route) => {
      const real = (await (await route.fetch()).json()) as Record<string, unknown>
      await route.fulfill({ json: { ...real, receipt: { ...readReceipt(999014, id), read: 'failed', errorKind: 'other', result: null } } })
    })
    await page.route('**/api/receipts/999014/images/*', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
    await page.reload()
    await expect(page.getByLabel('店')).toHaveValue('E2E レシート無し')
    await expect(page.locator('.photos')).toBeVisible()
    await expect(page.getByRole('button', { name: '自動読み取り結果に戻す' })).toHaveCount(0)
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await deleteExpense(page, id, origin)
  }
})
