// ホーム(基盤 §6 の主な流れ「ホームの合計」)。開発の D1 のデータによらず、画面の表示が同じ時点の API の応答と表 H に合うことを確かめる
import { expect, test } from '@playwright/test'
import { homeRows } from '../src/lib/itemCategories'
import { currentMonth, monthLabel, yen } from '../src/lib/format'
import type { HomeResponse } from '../src/lib/home'
import { savingsLine } from '../src/lib/savings'

test('合計・予算の行・ほか・固定費・そろそろ買う・へそくりが、API の応答から表 H で出した値と合う', async ({ page }) => {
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
    // へそくり(表 X)
    const saved = savingsLine(data.savings)
    const card = page.getByRole('region', { name: 'へそくりの累計' })
    if (saved === null) await expect(card).toHaveCount(0, quick)
    else {
      const total = card.locator('.savings-total')
      await expect(total).toHaveText(yen(saved.total), quick)
      // 負なら超過の色(§4.13)
      if (saved.total < 0) await expect(total).toHaveClass(/\bbad\b/, quick)
      else await expect(total).not.toHaveClass(/\bbad\b/, quick)
      const sub = card.getByText(/^見込み/)
      if (saved.withCurrent === null) await expect(sub).toHaveCount(0, quick)
      else await expect(sub).toHaveText(`見込み ${yen(saved.withCurrent)}`, quick)
    }
  }).toPass({ timeout: 60_000 })
})

test('前の月へ移ると月が URL に入り、次の月へ戻ると今月(URL から消える)。今月より先へは進めない', async ({ page }) => {
  await page.goto('/')
  const next = page.getByRole('button', { name: '次の月' })
  await expect(next).toBeDisabled()
  await page.getByRole('button', { name: '前の月' }).click()
  await expect(page).toHaveURL(/\?month=\d{4}-\d{2}$/)
  // 前の月ではへそくりを出さない(表 X の X5)
  await expect(page.getByRole('region', { name: '変動費' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'へそくりの累計' })).toHaveCount(0)
  await next.click()
  await expect(page).toHaveURL(/\/$/)
})

test('URL で先の月を渡しても今月を出す(表 X の脚注)', async ({ page }) => {
  await page.goto('/?month=2099-01')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(monthLabel(currentMonth()))
})

test('へそくり: 累計が負なら超過の色、今月の見込みが無ければ「見込み」を出さない(表 X の X2)', async ({ page }) => {
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), savings: { total: -1200, months: 2, current: null } } })
  })
  await page.goto('/')
  const card = page.getByRole('region', { name: 'へそくりの累計' })
  await expect(card.locator('.savings-total')).toHaveText(yen(-1200))
  await expect(card.locator('.savings-total')).toHaveClass(/\bbad\b/)
  await expect(card.getByText(/^見込み/)).toHaveCount(0)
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
