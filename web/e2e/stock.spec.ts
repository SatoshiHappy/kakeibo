// 在庫(基盤 §6 の主な流れ「在庫の 1つ使った」)。開発の D1 に名前の重ならない品物を足し、終わったら一覧から外す
import { expect, test, type Page } from '@playwright/test'
import { waitPersisted } from '../e2e-shared/persisted'

// 後始末: 試しの品物を一覧から外す(落ちたときも走る)
test.afterEach(async ({ page }, info) => {
  const list = (await (await page.request.get('/api/stock')).json()) as { items: { id: number; name: string; retired: boolean }[] }
  for (const i of list.items.filter((x) => !x.retired && x.name.startsWith(`E2E品物 ${info.project.name} `)))
    expect((await page.request.patch(`/api/stock/${i.id}`, { data: { retired: true } })).status()).toBe(200)
})

const card = (page: Page, name: string) => page.locator('.kcard').filter({ has: page.getByRole('button', { name: new RegExp(`^${name}`) }) })

test('品物を足す → 1つ使った → 取り消す → 数を直す → 外す・戻す。名前が重なると小窓の中で断られる', async ({ page }, info) => {
  // 390px と 402px が並んで走るので、名前に端末の名と乱数を入れて重ならないようにする
  const name = `E2E品物 ${info.project.name} ${crypto.randomUUID().slice(0, 8)}`
  await page.goto('/stock')

  await page.getByRole('button', { name: '+ 品物' }).click()
  const dialog = page.getByRole('dialog', { name: '品物を足す' })
  // 開いたときは入力欄に合わせない(キーボードを出さない。全部のシートで同じ = components/Sheet.tsx・見た目.md §5)
  await expect(dialog).toBeFocused()
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByLabel('今の数(買い置き)').fill('2')
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog).toBeHidden()

  const c = card(page, name)
  await expect(c.locator('.kleft b')).toHaveText('2')
  await expect(c.locator('.kpred')).toHaveText('ペースを覚えている途中')

  await c.getByRole('button', { name: `${name}を1つ使った` }).click()
  await expect(c.locator('.kleft b')).toHaveText('1')
  const undo = c.getByRole('button', { name: `${name}の「1つ使った」を取り消す` })
  await expect(undo).toBeVisible()
  await undo.click()
  await expect(c.locator('.kleft b')).toHaveText('2')
  await expect(undo).toBeHidden()

  await c.locator('.kmain').click()
  const edit = page.getByRole('dialog', { name: '品物を直す' })
  await expect(edit).toBeFocused()
  await edit.getByLabel('今の数(買い置き)').fill('0')
  await edit.getByRole('button', { name: '保存' }).click()
  await expect(edit).toBeHidden()
  await expect(c.getByRole('button', { name: '買い置きなし' })).toBeDisabled()
  await expect(c.locator('.kpred')).toHaveText('買い置きがありません')
  await expect(page.getByRole('region', { name: /在庫アラート/ }).getByText(name)).toBeVisible()

  await page.getByRole('button', { name: '+ 品物' }).click()
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('同じ名前の品物があります。')
  await dialog.getByRole('button', { name: 'やめる' }).click()
  await expect(dialog).toBeHidden()

  // 一覧から外すと「外した品物」に移り、戻すとカードに戻る
  await c.locator('.kmain').click()
  await edit.getByRole('button', { name: '一覧から外す' }).click()
  await expect(c).toHaveCount(0)
  await page.getByText(/^一覧から外した品物/).click()
  await page.getByRole('button', { name: `${name}を一覧に戻す` }).click()
  await expect(c).toBeVisible()

})

test('品物を直す小窓は、開いた後に取った応答から始める。端末に残した古い名前から始めない(基盤 表 E の E2・E4)', async ({ page }, info) => {
  const name = `E2E品物 ${info.project.name} ${crypto.randomUUID().slice(0, 8)}`
  await page.goto('/stock')
  const origin = new URL(page.url()).origin
  const created = await page.request.post('/api/stock', { headers: { origin }, data: { name, count: 1, notifyDays: 7 } })
  expect(created.status()).toBe(201)
  const { id } = (await created.json()) as { id: number }
  await page.reload()
  await expect(card(page, name)).toBeVisible()
  // 端末(IndexedDB の kakeibo-query)に古い名前が書かれるのを待ってから、ほかの端末で名前を変える
  await waitPersisted(page, name)
  expect((await page.request.patch(`/api/stock/${id}`, { headers: { origin }, data: { name: `${name} 新` } })).status()).toBe(200)
  // 開き直す。一覧の取り直しを遅らせ、その間に古い名前の品物を押す
  await page.route('**/api/stock', async (r) => {
    await new Promise((s) => setTimeout(s, 1500))
    await r.continue()
  })
  await page.reload()
  await card(page, name).locator('.kmain').click()
  const dialog = page.locator('dialog[open]')
  await expect(dialog).toContainText('読み込み中…')
  await expect(dialog.getByLabel('名前')).toHaveValue(`${name} 新`)
})

test('品物を直す小窓は、開いている間に一覧を取り直しても、入力を作った時の値と比べる。触っていない数は送らず、家族の「1つ使った」を巻き戻さない(基盤 表 E の E6)', async ({ page }, info) => {
  const name = `E2E品物 ${info.project.name} ${crypto.randomUUID().slice(0, 8)}`
  await page.goto('/stock')
  const origin = new URL(page.url()).origin
  const created = await page.request.post('/api/stock', { headers: { origin }, data: { name, count: 3, notifyDays: 7 } })
  expect(created.status()).toBe(201)
  const { id } = (await created.json()) as { id: number }
  await page.reload()
  await card(page, name).locator('.kmain').click()
  const dialog = page.getByRole('dialog', { name: '品物を直す' })
  await expect(dialog.getByLabel('今の数(買い置き)')).toHaveValue('3')
  // 開いている間に、ほかの端末で「1つ使った」(3 → 2)。こちらは画面に戻って一覧を取り直す
  expect((await page.request.post(`/api/stock/${id}/use`, { headers: { origin } })).status()).toBe(201)
  const refetched = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/stock' && r.request().method() === 'GET')
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await refetched
  // 入力は作った時のまま(取り直しで打っている欄を書き換えない)。日数だけ直して保存する
  await expect(dialog.getByLabel('今の数(買い置き)')).toHaveValue('3')
  await dialog.getByLabel('何日前から在庫アラート').fill('3')
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog).toBeHidden()
  const list = (await (await page.request.get('/api/stock')).json()) as { items: { id: number; quantity: number; notifyDays: number }[] }
  expect(list.items.find((i) => i.id === id)).toMatchObject({ quantity: 2, notifyDays: 3 })
})

test('在庫のシートもホームの ToDo と同じシート: つまみと題を下へ引くと閉じ、短く引くと戻る。シートの外を押すと閉じる(components/Sheet.tsx・見た目.md §5)', async ({ page }) => {
  await page.goto('/stock')
  const sheet = page.getByRole('dialog', { name: '品物を足す' })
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
  await page.getByRole('button', { name: '+ 品物' }).click()
  await expect(sheet).toBeFocused()
  await pull(40)
  await expect(sheet).toBeVisible()
  await pull(150)
  await expect(sheet).toBeHidden()
  await page.getByRole('button', { name: '+ 品物' }).click()
  await settle()
  const s = await sheet.boundingBox()
  if (!s) throw new Error('シートが無い')
  await page.mouse.click(s.x + s.width / 2, Math.max(2, s.y - 20))
  await expect(sheet).toBeHidden()
})
