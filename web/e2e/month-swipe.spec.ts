// 左右にはらって月を送る(見た目.md の表 MW)。計算(MW1〜MW5 の境目)は src/lib/monthSwipe.test.ts、ここは画面の指の扱い
import { expect, test, type Page } from '@playwright/test'
import { addMonths } from '../shared/dates'
import { currentMonth, monthLabel } from '../src/lib/format'

/** (x0, y) から (x1, y) へ、指を押したまま動かして離す */
async function drag(page: Page, x0: number, x1: number, y: number) {
  await page.mouse.move(x0, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 10, y + i)
  await page.mouse.up()
}

test('MW3・MW5 一覧を右へはらうと前の月、左へはらうと次の月。今月より先へは送らない', async ({ page }) => {
  const thisMonth = currentMonth()
  await page.goto('/list')
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toContainText(monthLabel(thisMonth))
  const box = await page.locator('main').boundingBox()
  const y = (box?.y ?? 200) + 200
  await drag(page, 60, 340, y)
  await expect(title).toContainText(monthLabel(addMonths(thisMonth, -1)))
  await expect(page).toHaveURL(/month=/)
  await drag(page, 340, 60, y)
  await expect(title).toContainText(monthLabel(thisMonth))
  // MW5 今月から左へはらっても今月のまま。はらう途中も中身は少しも動かない
  await page.mouse.move(340, y)
  await page.mouse.down()
  for (let i = 1; i <= 6; i++) await page.mouse.move(340 - i * 30, y + i)
  await expect(page.locator('main')).toHaveCSS('transform', /none|matrix\(1, 0, 0, 1, 0, 0\)/)
  await page.mouse.up()
  await page.waitForTimeout(400)
  await expect(title).toContainText(monthLabel(thisMonth))
})

test('MW6 一覧の絞り込みの札(横に動く所)から始めたはらいでは月を送らない。‹ › はそのまま使える', async ({ page }) => {
  const thisMonth = currentMonth()
  await page.goto('/list')
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toContainText(monthLabel(thisMonth))
  const chips = await page.getByRole('group', { name: '絞り込み' }).boundingBox()
  if (!chips) throw new Error('絞り込みの札が無い')
  await drag(page, chips.x + 20, chips.x + 300, chips.y + chips.height / 2)
  await page.waitForTimeout(400)
  await expect(title).toContainText(monthLabel(thisMonth))
  await page.getByRole('button', { name: '前の月' }).click()
  await expect(title).toContainText(monthLabel(addMonths(thisMonth, -1)))
})

test('MW6 ホームの ToDo の箱から始めたはらいでは、中身が空でも月を送らない。箱の外からなら送る', async ({ page }) => {
  await page.goto('/')
  const card = page.locator('section[aria-labelledby="todo-h"]')
  await expect(card).toBeVisible()
  const box = await card.boundingBox()
  if (!box) throw new Error('ToDo の箱が無い')
  await drag(page, box.x + 30, box.x + 330, box.y + box.height / 2)
  await page.waitForTimeout(400)
  await expect(page).not.toHaveURL(/month=/)
  // 箱の外(今月の面)からなら前の月へ
  await drag(page, 40, 340, Math.max(120, box.y - 120))
  await expect(page).toHaveURL(/month=/)
})
