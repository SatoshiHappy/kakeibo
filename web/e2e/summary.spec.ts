// 推移と総計(データと照合 §4.1・§4.4・表 G)
import { expect, test } from '@playwright/test'
import { currentMonth, monthLabel } from '../src/lib/format'

test('推移: 期間を選ぶと表の月の数が変わり、月を押すとその月の内訳になる', async ({ page }) => {
  await page.goto('/trend')
  const table = page.getByRole('region', { name: '月ごとの表' })
  await expect(table.getByRole('row')).toHaveCount(1 + 6)
  // 表 G の G4: 臨時はグラフに出さず(印・額・凡例なし)、額は月の表の臨時の列で見る
  const chart = page.getByRole('region', { name: '毎月変わる支出の推移' })
  await expect(chart.getByText(/臨時/)).toHaveCount(0)
  await expect(chart.locator('.recharts-reference-dot')).toHaveCount(0)
  await expect(table.getByRole('columnheader', { name: '臨時' })).toBeVisible()
  await page.getByRole('button', { name: '12か月' }).click()
  await expect(table.getByRole('row')).toHaveCount(1 + 12)
  await expect(page.getByRole('region', { name: `${monthLabel(currentMonth())}の内訳` })).toBeVisible()
  // 今月の行は途中の月と分かる(読み上げは「2026年11月(途中)」と区切る)
  await expect(table.getByRole('button', { name: `${monthLabel(currentMonth())}(途中)`, exact: true })).toBeVisible()
  const prev = table.getByRole('row').nth(2).getByRole('button')
  const label = (await prev.textContent())!
  await prev.click()
  await expect(prev).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: `${label}の内訳` })).toBeVisible()
})

test('総計: 種類ごとにまとめ、今年・去年・通算を選べる', async ({ page }) => {
  await page.goto('/totals')
  for (const name of ['臨時', '毎月変わる', '固定費']) await expect(page.getByRole('region', { name })).toBeVisible()
  // 医療費控除の目安は i の中にしまい、押すと出る
  await expect(page.getByText(/医療費控除の目安:/)).toBeHidden()
  await page.getByRole('button', { name: '医療費控除の目安' }).click()
  await expect(page.getByText(/医療費控除の目安:/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/医療費控除の目安:/)).toBeHidden()
  await page.getByRole('button', { name: '通算' }).click()
  await expect(page.getByText('記録のすべて', { exact: true })).toBeVisible()
  // 通算は何年もの合計なので、年の目安の i は出さない
  await expect(page.getByRole('button', { name: '医療費控除の目安' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '固定費' }).getByText('家賃')).toBeVisible()
})
