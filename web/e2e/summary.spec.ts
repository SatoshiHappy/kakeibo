// 推移と総計(データと照合 §4.1・§4.4・表 G)
import { expect, test } from '@playwright/test'
import { currentMonth, monthLabel, yen } from '../src/lib/format'
import { periodMonths, type SavingsMonth } from '../src/lib/trend'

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

test('推移の浮いた額(表 I): 累計の線の枠と題の額が応答に合い、点の無い期間では出さない', async ({ page }) => {
  const savings: SavingsMonth[] = [
    { month: periodMonths(currentMonth(), 2)[0]!, budget: 10000, spent: 12000, saved: -2000, withdrawn: 3000, cumulative: -5000, estimated: false },
    { month: currentMonth(), budget: 10000, spent: 4000, saved: 6000, withdrawn: 0, cumulative: 1000, estimated: true },
  ]
  await page.route('**/api/summary/trend?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), savings, savingsTotal: -5000 } })
  })
  await page.goto('/trend')
  const panel = page.getByRole('region', { name: '浮いた額の累計' })
  await expect(panel.getByRole('heading')).toContainText(yen(-5000))
  await expect(panel).toContainText(`今月の分を足すと ${yen(1000)}`)
  // I1・I2: 実線と面、今月の見込みの点線と白い点を描く
  await expect(panel.locator('.saved .recharts-area-curve')).toHaveCount(1)
  await expect(panel.locator('.savedest .recharts-line-curve')).toHaveCount(1)
  await expect(panel.locator('.estdot')).toHaveCount(1)
  // I6: 前の月の内訳に浮いた額と貯蓄から使った額
  const table = page.getByRole('region', { name: '月ごとの表' })
  await table.getByRole('row').nth(2).getByRole('button').click()
  const prev = page.getByRole('region', { name: `${monthLabel(savings[0]!.month)}の内訳` })
  await expect(prev).toContainText(yen(-2000))
  await expect(prev).toContainText(`貯蓄から使った${yen(-3000)}`)
  // I4: 点が無ければ枠を出さない
  await page.unroute('**/api/summary/trend?*')
  await page.route('**/api/summary/trend?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), savings: [], savingsTotal: 0 } })
  })
  await page.getByRole('button', { name: '12か月' }).click()
  await expect(page.getByRole('region', { name: '月ごとの表' }).getByRole('row')).toHaveCount(1 + 12)
  await expect(page.getByRole('region', { name: '浮いた額の累計' })).toHaveCount(0)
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
