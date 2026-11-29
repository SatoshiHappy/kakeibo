// 確かめて保存の守り(独立レビューの直し。データと照合 §4.7・表 V)
// - 保存の応答だけが落ちた後に直して押し直すと、直した内容で保存される(送り直しは reused → PUT)
// - 支出を直す画面は、端末に残った古い応答でなく、開いた後に取った値から始める
// - 手で入力している途中に読み取りが終わっても、入力を置き換えない
// - 読めたレシートの「読み直す」は、直していた入力を捨てて読み直した結果から始め直す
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

test('RR7 RV3 RV4 読めたレシートの「読み直す」: 読み直す間は入力を止め、通ったら直していた入力を捨てて読み直した結果から始め直す(表 V の V1)', async ({ page }) => {
  await page.goto('/capture')
  // 口は読み直す間(回を進めてから読み終えるまで)読み取り中を返す
  const state: ReceiptState = { read: 'read', store: 'AI の店' }
  const receipt = await fakeReceipt(page, 999002, state)
  const asked: unknown[] = []
  let release = () => {}
  const answered = new Promise<void>((r) => (release = r))
  await page.route('**/api/receipts/999002/read', async (route) => {
    asked.push(route.request().postDataJSON())
    state.read = 'reading'
    await answered
    Object.assign(state, { read: 'read', store: '読み直した店', attempt: 2 })
    await route.fulfill({ json: receipt() })
  })
  await page.goto('/receipts/999002')
  await expect(page.getByLabel('店')).toHaveValue('AI の店')
  await page.getByLabel('店').fill('直した店')
  // 続けて押しても 1 回だけ頼む
  await page.getByRole('button', { name: '読み直す' }).click({ clickCount: 2 })
  // 読み直す間は入力を止める(押せない・入れられない)
  await expect(page.getByRole('button', { name: '読み直しています…' })).toBeDisabled()
  await expect(page.locator('div.panel').filter({ has: page.getByLabel('店') })).toHaveAttribute('inert', '')
  await expect(page.locator('section[aria-labelledby="items-title"]')).toHaveAttribute('inert', '')
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '捨てる' })).toBeDisabled()
  // 読み直す間に画面が読み込み直しても(窓に戻った時)、読み取り中の画面に移らず入力はそのまま
  await refocus(page, 999002)
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  await expect(page.getByText('読み取り中…')).toHaveCount(0)
  release()
  await expect(page.getByLabel('店')).toHaveValue('読み直した店')
  expect(asked).toEqual([{ reread: true }])
  await expect(page.getByRole('button', { name: '読み直す' })).toBeEnabled()
  // 読み直しの後の読み込みが差し替えの口を通っている途中に閉じても落とさない
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

/** 差し替えるレシートの状態(read は表 R の表示、store は AI が読んだ店、attempt は読みの回、expenseId はほかの端末が保存した支出) */
type ReceiptState = { read: 'read' | 'failed' | 'reading'; store: string; attempt?: number; expenseId?: number }

/** 確かめて保存の画面のレシートを差し替える(id ごと。state を書き換えると、次の読み込みからその状態を返す) */
async function fakeReceipt(page: Page, id: number, state: ReceiptState) {
  const receipt = () => ({
    id,
    uploadedAt: '2026-11-16T00:00:00Z',
    read: state.read,
    attempt: state.attempt ?? 1,
    errorKind: state.read === 'failed' ? 'invalid_output' : null,
    model: 'anthropic/claude-sonnet-5-5',
    result:
      state.read === 'read'
        ? {
            storeName: state.store,
            purchasedOn: '2026-11-15',
            paymentMethod: 'household_other', fromAssetId: null,
            items: [{ name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1, stockItemId: null, stockQuantity: null }],
            adjustments: [],
            printedTotal: 238,
          }
        : null,
    expenseId: state.expenseId ?? null,
    images: [{ position: 1, stored: true }],
  })
  await page.route(`**/api/expense-form?receipt=${id}`, async (route) => {
    const real = (await (await route.fetch({ url: route.request().url().replace(/\?.*$/, '') })).json()) as Record<string, unknown>
    await route.fulfill({ json: { ...real, receipt: receipt() } })
  })
  await page.route(`**/api/receipts/${id}/images/*`, (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  return receipt
}

/** 窓を裏に回して戻す(画面が読み込み直す)。その読み込みの応答を待つ */
async function refocus(page: Page, id: number) {
  const refetched = page.waitForResponse(`**/api/expense-form?receipt=${id}`)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    window.dispatchEvent(new Event('visibilitychange'))
  })
  await refetched
}

test('RV7 RV8 読み直しが断られた・届かなかったら、入力はそのままで知らせる(何も捨てない。読み直す間の読み込みが読み取り中を返していても)', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店' }
  await fakeReceipt(page, 999003, state)
  let answer: 'refused' | 'offline' = 'refused'
  let release = () => {}
  await page.route('**/api/receipts/999003/read', async (route) => {
    // 読み直す間の読み込みは読み取り中を返す
    state.read = 'reading'
    await new Promise<void>((r) => (release = r))
    state.read = 'read'
    if (answer === 'refused') await route.fulfill({ status: 409, json: { error: 'images_not_stored' } })
    else await route.abort('internetdisconnected')
  })
  await page.goto('/receipts/999003')
  await page.getByLabel('店').fill('直した店')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByRole('button', { name: '読み直しています…' })).toBeDisabled()
  await refocus(page, 999003)
  release()
  await expect(page.getByRole('alert')).toContainText('写真が届いていない')
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  // 届かなかった(通信の誤り): 入力はそのまま。口で読み直しが進んでいるかもしれないので、読み込めるまで「読み直す」を出さない
  answer = 'offline'
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByRole('button', { name: '読み直しています…' })).toBeDisabled()
  await refocus(page, 999003)
  release()
  await expect(page.getByRole('alert')).toContainText('通信できませんでした')
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  await expect(page.getByRole('button', { name: '読み直す' })).toBeEnabled()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV5 読み直しの応答だけが届かず、口では読み直せていた → 取れた応答の回が進んでいれば、その結果で入力を作り直す(AI をもう一度呼ばない)', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店', attempt: 1 }
  await fakeReceipt(page, 999005, state)
  let asked = 0
  await page.route('**/api/receipts/999005/read', async (route) => {
    asked++
    // 口では読み直して書いたが、応答は網の途中で落ちた
    Object.assign(state, { read: 'read', store: '口で読み直した店', attempt: 2 })
    await route.abort('internetdisconnected')
  })
  await page.goto('/receipts/999005')
  await page.getByLabel('店').fill('直した店')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('口で読み直した店')
  expect(asked).toBe(1)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV1 読み直す間にほかの端末で保存された → 読み直しを終え、保存済みの支出へ移る', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店' }
  await fakeReceipt(page, 999006, state)
  await page.route('**/api/receipts/999006/read', async (route) => {
    state.expenseId = 888888
    await route.fulfill({ status: 409, json: { error: 'saved_receipt' } })
  })
  await page.goto('/receipts/999006')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page).toHaveURL(/\/expenses\/888888/)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RR5 読めなかったレシート(V3)の「読み直す」: 手で入れた入力を捨てて、読めた結果から始め直す', async ({ page }) => {
  await page.goto('/capture')
  const state: { read: 'read' | 'failed'; store: string } = { read: 'failed', store: '読み直した店' }
  const receipt = await fakeReceipt(page, 999004, state)
  await page.route('**/api/receipts/999004/read', async (route) => {
    state.read = 'read'
    await route.fulfill({ json: receipt() })
  })
  await page.goto('/receipts/999004')
  await page.getByLabel('店').fill('手で入れた店')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('読み直した店')
  await expect(page.getByRole('button', { name: 'AI の結果に入れ替える' })).toHaveCount(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV7 断られて取れた応答が押す前と同じでも、読み直しの間を抜けて入力はそのまま', async ({ page }) => {
  await page.goto('/capture')
  await fakeReceipt(page, 999007, { read: 'read', store: 'AI の店' })
  await page.route('**/api/receipts/999007/read', (route) => route.fulfill({ status: 409, json: { error: 'images_not_stored' } }))
  await page.goto('/receipts/999007')
  await page.getByLabel('店').fill('直した店')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByRole('alert')).toContainText('写真が届いていない')
  await expect(page.getByRole('button', { name: '読み直す' })).toBeEnabled()
  await expect(page.locator('section[aria-labelledby="items-title"]')).not.toHaveAttribute('inert', '')
  await expect(page.getByLabel('店')).toHaveValue('直した店')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV5 取れた応答で先に作り直した後に、口の応答が遅れて届いても入力をもう一度作り直さない', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店', attempt: 1 }
  const receipt = await fakeReceipt(page, 999008, state)
  let release = () => {}
  await page.route('**/api/receipts/999008/read', async (route) => {
    // 口は読み直して書いた(5 秒ごとの読み込みがそれを取る)が、応答は遅れて届く
    Object.assign(state, { read: 'read', store: '読み直した店', attempt: 2 })
    await new Promise<void>((r) => (release = r))
    await route.fulfill({ json: receipt() })
  })
  await page.goto('/receipts/999008')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('読み直した店', { timeout: 15_000 })
  await page.getByLabel('店').fill('作り直した後に直した店')
  const late = page.waitForResponse('**/api/receipts/999008/read')
  release()
  await late
  // 「作り直されない」ことを見るので、遅れた応答を画面が受けて作り直すだけの間(数 ms)より長く待ってから確かめる
  await page.waitForTimeout(500)
  await expect(page.getByLabel('店')).toHaveValue('作り直した後に直した店')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV5 取れた応答で作り直した後は、前の口の応答が届く前でも「読み直す」を押せる', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店', attempt: 1 }
  await fakeReceipt(page, 999009, state)
  const asked: unknown[] = []
  await page.route('**/api/receipts/999009/read', async (route) => {
    asked.push(route.request().postDataJSON())
    // 口は読み直して書いたが、応答は返らない(届かないまま)
    Object.assign(state, { read: 'read', store: `読み直した店 ${asked.length}`, attempt: (state.attempt ?? 1) + 1 })
    await new Promise<void>(() => {})
  })
  await page.goto('/receipts/999009')
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByLabel('店')).toHaveValue('読み直した店 1', { timeout: 15_000 })
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByRole('button', { name: '読み直しています…' })).toBeDisabled()
  await expect.poll(() => asked).toEqual([{ reread: true }, { reread: true }])
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('RV9 前の読み直しの応答が遅れて届いても、今の読み直し(届かず、その後も読み込めていない)を終えない', async ({ page }) => {
  await page.goto('/capture')
  const state: ReceiptState = { read: 'read', store: 'AI の店', attempt: 1 }
  const receipt = await fakeReceipt(page, 999010, state)
  let releaseFirst = () => {}
  let calls = 0
  await page.route('**/api/receipts/999010/read', async (route) => {
    calls++
    if (calls === 1) {
      // 1 回目: 口は読み直して書いたが、応答は遅れて届く
      Object.assign(state, { read: 'read', store: '1 回目に読んだ店', attempt: 2 })
      await new Promise<void>((r) => (releaseFirst = r))
      await route.fulfill({ json: receipt() })
    } else {
      // 2 回目: 届かない。この後は確かめて保存の読み込みも届かない(圏外)
      await page.route('**/api/expense-form?receipt=999010', (r) => r.abort('internetdisconnected'))
      await route.abort('internetdisconnected')
    }
  })
  await page.goto('/receipts/999010')
  await page.getByRole('button', { name: '読み直す' }).click()
  // 5 秒ごとの読み込みが 1 回目の結果を取り、作り直す(RV5)
  await expect(page.getByLabel('店')).toHaveValue('1 回目に読んだ店', { timeout: 15_000 })
  await page.getByRole('button', { name: '読み直す' }).click()
  await expect(page.getByRole('alert')).toContainText('つながったら、読み直しの結果を確かめます')
  // 遅れた応答を画面が受け終えた(onSuccess の後の onSettled が読み込み直しを頼んだ)のを待ってから確かめる
  const settled = page.waitForRequest('**/api/expense-form?receipt=999010')
  releaseFirst()
  await settled
  await expect(page.getByRole('button', { name: '読み直しています…' })).toBeDisabled()
  await expect(page.getByLabel('店')).toHaveValue('1 回目に読んだ店')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
