// ホーム(基盤 §6 の主な流れ「ホームの合計」)。開発の D1 のデータによらず、画面の表示が同じ時点の API の応答と表 H に合うことを確かめる
import { expect, test } from '@playwright/test'
import { homeRows } from '../src/lib/itemCategories'
import { currentMonth, monthLabel, yen } from '../src/lib/format'
import type { HomeResponse } from '../src/lib/home'
import { accountRows } from '../src/lib/account'

test('合計・予算の行・ほか・固定費・そろそろ買う・口座の内訳が、API の応答から表 H で出した値と合う', async ({ page }) => {
  // 並んで走る E2E が同じ手元の D1 に支出を書くので、読んでから画面を出すまでに変わったら読み直してやり直す
  await expect(async () => {
    const data = (await (await page.request.get(`/api/home?month=${currentMonth()}`)).json()) as HomeResponse
    const rows = homeRows(data.itemCategories)
    await page.goto('/')
    const summary = page.getByRole('region', { name: '変動費' })
    // 待ちは短くし、合わなければ読み直してやり直す
    const quick = { timeout: 5_000 }
    await expect(summary.locator('.big')).toHaveText(yen(rows.variableTotal), quick)
    await expect(summary.locator('.ccard .name')).toHaveText([...rows.budgetRows.map((r) => r.name), ...(rows.other ? ['ほか'] : [])], quick)
    if (rows.fixed) await expect(summary.locator('.fixedline')).toContainText(yen(rows.fixed.amount), quick)
    const soon = page.getByRole('navigation', { name: '在庫アラート・要確認' })
    await expect(soon.locator('.lsub .lname')).toHaveText(data.stockSoon.slice(0, 5).map((s) => s.name), quick)
    // 口座の内訳(表 AB)
    const card = page.getByRole('region', { name: '口座の内訳' })
    if (data.account === null) await expect(card.getByRole('button', { name: '残高を入れる' })).toBeVisible(quick)
    else {
      await expect(card.locator('.savings-total')).toHaveText(yen(data.account.hesokuri), quick)
      await expect(card.locator('dd')).toHaveCount(accountRows(data.account).length, quick)
    }
  }).toPass({ timeout: 60_000 })
})

test('前の月へ移ると月が URL に入り、次の月へ戻ると今月(URL から消える)。今月より先へは進めない', async ({ page }) => {
  await page.goto('/')
  const next = page.getByRole('button', { name: '次の月' })
  await expect(next).toBeDisabled()
  await page.getByRole('button', { name: '前の月' }).click()
  await expect(page).toHaveURL(/\?month=\d{4}-\d{2}$/)
  // 前の月では口座の内訳を出さない(表 AB)
  await expect(page.getByRole('region', { name: '変動費' })).toBeVisible()
  await expect(page.getByRole('region', { name: '口座の内訳' })).toHaveCount(0)
  await next.click()
  await expect(page).toHaveURL(/\/$/)
})

test('URL で先の月を渡しても今月を出す(画面の月は今月で止まる)', async ({ page }) => {
  await page.goto('/?month=2099-01')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(monthLabel(currentMonth()))
})

test('口座の内訳: へそくりが負なら赤、結婚資金に足りなければその額を出す(表 AB の AB3・AB4)。内訳はその場で開く', async ({ page }) => {
  const account = {
    balance: { recordedOn: '2026-11-20', amount: 50000 },
    emergency: 0,
    wedding: 75000,
    fixed: 0,
    cardUnbilled: 0,
    receivable: 0,
    reserved: 0,
    budgetRest: 0,
    hesokuri: -25000,
    weddingShortage: 25000,
  }
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), account } })
  })
  await page.goto('/')
  const card = page.getByRole('region', { name: '口座の内訳' })
  await expect(card.locator('.savings-total')).toHaveText(yen(-25000))
  await expect(card.locator('.savings-total')).toHaveClass(/\bbad\b/)
  await expect(card.getByText(`結婚資金に ${yen(25000)} 足りません`)).toBeVisible()
  await card.getByText('内訳', { exact: true }).click()
  const rows = card.locator('dl.acct')
  await expect(rows.getByRole('button', { name: '口座残高の説明' })).toBeVisible()
  await expect(rows.getByRole('button', { name: '残り予算の説明' })).toBeVisible()
  // 内訳の行ごとの i ボタンでその行の中身を、へそくりの i ボタンで計算式を出す
  await rows.getByRole('button', { name: '固定費の説明' }).click()
  await expect(page.getByRole('note', { name: '固定費の説明' })).toContainText('1 か月の間に出る固定費')
  await page.keyboard.press('Escape')
  await card.getByRole('button', { name: 'へそくりの説明' }).click()
  await expect(page.getByRole('note', { name: 'へそくりの説明' })).toContainText('へそくり = 口座残高 − もしもの時のお金')
})

test('口座の内訳: 残高を入れると、今日の残高からへそくりを出す(表 AD の AD1)', async ({ page }) => {
  await page.goto('/')
  const card = page.getByRole('region', { name: '口座の内訳' })
  await card.getByRole('button', { name: '残高を入れる' }).click()
  const dialog = page.getByRole('dialog', { name: '今日の家計の口座の残高' })
  await dialog.getByLabel('残高(円)').fill('1,234,567')
  await dialog.getByRole('button', { name: '記録する' }).click()
  await expect(dialog).toBeHidden()
  await expect(card.locator('.savings-total')).toBeVisible()
  await expect(card.getByText(/の残高から/)).toBeVisible()
})

test('円グラフは押しても選ばれない(飾りの絵。読み上げは role="img" の 1 つの説明だけ)', async ({ page }) => {
  // 手元の D1 に今月の支出が無くても円を出す
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    const itemCategories = [1, 2].map((id) => ({ itemCategoryId: id, name: `商品カテゴリ${id}`, kind: 'variable', amount: id * 1000, budget: 5000 }))
    await route.fulfill({ response: res, json: { ...(await res.json()), itemCategories } })
  })
  await page.goto('/')
  const donut = page.locator('.donut')
  await expect(donut.locator('svg')).toBeVisible()
  // 押せる・選べる所を持たない(Recharts の既定は svg と円の塊に tabindex="0" を付け、押すと枠が出る)
  await expect(donut.locator('[tabindex]:not([tabindex="-1"])')).toHaveCount(0)
  // 輪の上(中心 42・半径 24〜40 の真上)を押す
  await donut.click({ position: { x: 42, y: 10 } })
  expect(await donut.evaluate((el) => el.contains(document.activeElement))).toBe(false)
})
