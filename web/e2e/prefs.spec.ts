// 商品カテゴリと予算(データと照合 §4.11)。予算は入力欄を離れると保存し、商品カテゴリの名前は小窓で直す。終わったら元に戻す
import { expect, test } from '@playwright/test'
import { addMonths } from '../shared/dates'
import { currentMonth, monthLabel } from '../src/lib/format'

type Prefs = { itemCategories: { id: number; name: string; budget: number | null; budgetFrom: string | null }[] }

test('予算を入れて離れると保存し、空にすると予算なし。商品カテゴリの名前を直せ、重なる名前は断られる', async ({ page }, info) => {
  // 390px と 402px が並んで走るので、端末の幅ごとに別の商品カテゴリを使う
  const [id, name] = info.project.name.endsWith('390') ? [11, '教育'] : [12, '交際']
  const prefs = async () => ((await (await page.request.get(`/api/prefs?month=${currentMonth()}`)).json()) as Prefs).itemCategories.find((c) => c.id === id)!
  await page.goto('/prefs')
  const origin = new URL(page.url()).origin
  try {
    const input = page.getByLabel(name, { exact: true })
    await input.fill('12,345')
    await input.blur()
    await expect.poll(async () => (await prefs()).budget).toBe(12345)
    await page.getByLabel(name, { exact: true }).fill('')
    await page.getByLabel(name, { exact: true }).blur()
    await expect.poll(async () => (await prefs()).budget).toBeNull()

    // カテゴリ名を押すと、そのカテゴリを直す小窓が開く
    await page.getByRole('button', { name: `${name}を直す` }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading')).toHaveText(`「${name}」を直す`)
    await dialog.getByLabel('名前').fill(`${name} E2E`)
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByLabel(`${name} E2E`, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: '商品カテゴリを追加' }).click()
    await dialog.getByLabel('名前').fill('食費')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('同じ名前の商品カテゴリがあります。')
    await dialog.getByRole('button', { name: 'やめる' }).click()
    await expect(dialog).toBeHidden()
  } finally {
    await page.request.patch(`/api/item-categories/${id}`, { headers: { origin }, data: { name } })
  }
})

test('‹ 月 › で次の月へ移って予算を入れると、その月から効き、前の月は変わらない。読めない値が残っていれば移らない', async ({ page }, info) => {
  const [id, name] = info.project.name.endsWith('390') ? [11, '教育'] : [12, '交際']
  const thisMonth = currentMonth()
  const next = addMonths(thisMonth, 1)
  const prefsOf = async (month: string) => ((await (await page.request.get(`/api/prefs?month=${month}`)).json()) as Prefs).itemCategories.find((c) => c.id === id)!
  const before = await prefsOf(thisMonth)
  // 予算の行は消せない(§1.4)ので、終わったら次の月に前から効いていた額を入れ直す(効く額は前と同じ。前の月から続いていた額なら、次の月の行が残る = 負担額の E2E と同じ)
  const nextBefore = await prefsOf(next)
  await page.goto('/prefs')
  const origin = new URL(page.url()).origin
  try {
    await page.getByLabel(name, { exact: true }).fill('abc')
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('alert')).toContainText(`${name}: 予算は 0 以上の数で`)
    // 誤りを閉じた後に押しても移らず、誤りを出し直して読めない欄にフォーカスを移す
    await page.getByRole('button', { name: '閉じる' }).click()
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('alert')).toContainText(`${name}: 予算は 0 以上の数で`)
    await expect(page.getByLabel(name, { exact: true })).toBeFocused()
    await expect(page.getByRole('region', { name: `${monthLabel(thisMonth)}の予算` })).toBeVisible()
    await expect(page.getByLabel(name, { exact: true })).toHaveValue('abc')
    await page.getByLabel(name, { exact: true }).fill(before.budget === null ? '' : String(before.budget))
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('region', { name: `${monthLabel(next)}の予算` })).toBeVisible()
    const input = page.getByLabel(name, { exact: true })
    await input.fill('2,345')
    await input.blur()
    await expect.poll(async () => prefsOf(next)).toMatchObject({ budget: 2345, budgetFrom: next })
    await expect(page.locator('.scard', { has: page.getByLabel(name, { exact: true }) }).locator('.sub')).toHaveText('この月から')
    await page.getByRole('button', { name: '前の月' }).click()
    await expect(page.getByRole('region', { name: `${monthLabel(thisMonth)}の予算` })).toBeVisible()
    await expect(page.getByLabel(name, { exact: true })).toHaveValue(before.budget === null ? '' : before.budget.toLocaleString('en-US'))
    expect(await prefsOf(thisMonth)).toMatchObject({ budget: before.budget, budgetFrom: before.budgetFrom })
  } finally {
    expect((await page.request.put('/api/budgets', { headers: { origin }, data: { itemCategoryId: id, fromMonth: next, amount: nextBefore.budget } })).ok()).toBe(true)
  }
})


test('商品カテゴリの画面: 種類ごとの箱の行を押すと直す小窓が開き、箱の「＋ 追加」はその種類で足す', async ({ page }, info) => {
  // 390px と 402px が並んで走るので、端末の幅ごとに別の商品カテゴリを使う
  const name = info.project.name.endsWith('390') ? '家賃' : '通信'
  type Cats = { itemCategories: { id: number; name: string }[] }
  const id = ((await (await page.request.get('/api/item-categories')).json()) as Cats).itemCategories.find((c) => c.name === name)!.id
  await page.goto('/settings')
  await page.getByRole('link', { name: '商品カテゴリ ›', exact: true }).click()
  await expect(page).toHaveURL(/\/item-categories$/)
  const origin = new URL(page.url()).origin
  try {
    const fixed = page.getByRole('region', { name: '固定費' })
    await fixed.getByRole('button', { name: `${name}を直す` }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading')).toHaveText(`「${name}」を直す`)
    await dialog.getByLabel('名前').fill(`${name} E2E`)
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog).toBeHidden()
    await expect(fixed.getByRole('button', { name: `${name} E2Eを直す` })).toBeVisible()

    // 選べる種類は変動費・固定費だけ(特別費は負担で選ぶ = データと照合 表 BD。2026-12-18)
    await page.getByRole('region', { name: '変動費' }).getByRole('button', { name: '変動費の商品カテゴリを追加' }).click()
    await expect(dialog.getByRole('heading')).toHaveText('商品カテゴリを追加する')
    await expect(dialog.getByLabel('種類')).toHaveValue('variable')
    await dialog.getByRole('button', { name: 'やめる' }).click()
    await expect(dialog).toBeHidden()
  } finally {
    await page.request.patch(`/api/item-categories/${id}`, { headers: { origin }, data: { name } })
  }
})
