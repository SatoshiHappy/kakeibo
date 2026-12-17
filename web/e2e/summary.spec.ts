// 推移と総計(データと照合 §4.1・§4.4・表 G)
import { expect, test } from '@playwright/test'
import { currentMonth, monthLabel, yen } from '../src/lib/format'
import { periodMonths, type SavingsMonth } from '../src/lib/trend'

test('推移: 期間を選ぶと表の月の数が変わり、月を押すとその月の内訳になる', async ({ page }) => {
  await page.goto('/trend')
  const table = page.getByRole('region', { name: '月ごとの表' })
  await expect(table.getByRole('row')).toHaveCount(1 + 6)
  // 表 G の G4: 特別費はグラフに出さず(印・額・凡例なし)、額は月の表の特別費の列で見る
  const chart = page.getByRole('region', { name: '変動費の推移' })
  await expect(chart.getByText(/旅行|引っ越し|結婚|家電|臨時その他/)).toHaveCount(0)
  await expect(chart.locator('.recharts-reference-dot')).toHaveCount(0)
  await expect(table.getByRole('columnheader', { name: '特別費' })).toBeVisible()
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

test('推移のへそくり(表 I): 累計の線の枠と題の額が応答に合い、点の無い期間では出さない', async ({ page }) => {
  const savings: SavingsMonth[] = [
    { month: periodMonths(currentMonth(), 2)[0]!, budget: 10000, spent: 12000, saved: -2000, withdrawn: 3000, cumulative: -5000, estimated: false },
    { month: currentMonth(), budget: 10000, spent: 4000, saved: 6000, withdrawn: 0, cumulative: 1000, estimated: true },
  ]
  await page.route('**/api/summary/trend?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), savings, savingsTotal: -5000 } })
  })
  await page.goto('/trend')
  const panel = page.getByRole('region', { name: '予算残の累計' })
  await expect(panel.getByRole('heading')).toContainText(yen(-5000))
  await expect(panel).toContainText(`見込み ${yen(1000)}`)
  // I1・I2: 実線と面、今月の見込みの点線と白い点を描く
  await expect(panel.locator('.saved .recharts-area-curve')).toHaveCount(1)
  await expect(panel.locator('.savedest .recharts-line-curve')).toHaveCount(1)
  await expect(panel.locator('.estdot')).toHaveCount(1)
  // I6: 前の月の内訳にへそくりとへそくりから使った額
  const table = page.getByRole('region', { name: '月ごとの表' })
  await table.getByRole('row').nth(2).getByRole('button').click()
  const prev = page.getByRole('region', { name: `${monthLabel(savings[0]!.month)}の内訳` })
  await expect(prev).toContainText(yen(-2000))
  await expect(prev).toContainText(`へそくりから使った${yen(-3000)}`)
  // I4: 点が無ければ枠を出さない
  await page.unroute('**/api/summary/trend?*')
  await page.route('**/api/summary/trend?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), savings: [], savingsTotal: 0 } })
  })
  await page.getByRole('button', { name: '12か月' }).click()
  await expect(page.getByRole('region', { name: '月ごとの表' }).getByRole('row')).toHaveCount(1 + 12)
  await expect(page.getByRole('region', { name: '予算残の累計' })).toHaveCount(0)
})

test('総計: 種類ごとにまとめ、既定は今月の 1 か月。始めと終わりの月を選べ、始めを終わりより後にすると終わりも揃う', async ({ page }) => {
  await page.goto('/totals')
  // 特別費の箱は特別費の負担の商品がある期間だけ(2026-12-18 から特別費は商品カテゴリの種類でなく負担 = データと照合 表 BD)
  for (const name of ['変動費', '固定費']) await expect(page.getByRole('region', { name })).toBeVisible()
  // 合計の箱 = 種類ごとの小計の和(2026-12-03 利用者「合計額の箱もあっていいと思った」)
  const yenOf = async (name: string) => Number((await page.getByRole('region', { name, exact: true }).locator('h2 .num').innerText()).replace(/[¥,]/g, ''))
  const kinds = await page.locator('section.panel[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? '').filter((n) => n !== '合計'))
  let sum = 0
  for (const k of kinds) sum += await yenOf(k)
  expect(await yenOf('合計')).toBe(sum)
  // 変動費＋固定費 = 2 つの種類の小計の和(2026-12-03 利用者「変動費＋固定費は別で出してほしい」)
  const living = Number((await page.getByRole('region', { name: '合計', exact: true }).locator('li', { hasText: '変動費＋固定費' }).locator('.num').innerText()).replace(/[¥,]/g, ''))
  expect(living).toBe((await yenOf('変動費')) + (await yenOf('固定費')))
  const thisMonth = currentMonth()
  const from = page.getByLabel('始めの月')
  const to = page.getByLabel('終わりの月')
  await expect(from).toHaveValue(thisMonth)
  await expect(to).toHaveValue(thisMonth)
  // 医療費控除の目安は i の中にしまい、押すと出る
  await expect(page.getByText(/医療費控除の目安:/)).toBeHidden()
  await page.getByRole('button', { name: '医療費控除の目安' }).click()
  await expect(page.getByText(/医療費控除の目安:/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/医療費控除の目安:/)).toBeHidden()
  // 選べる月があれば、終わりを前の月にすると始めもそこへ揃う(範囲が逆にならない)
  const options = await to.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))
  const older = options.at(-1)
  if (older && older !== thisMonth) {
    const req = page.waitForRequest((r) => r.url().includes(`/api/summary/totals?from=${older}&to=${older}`))
    await to.selectOption(older)
    await req
    await expect(from).toHaveValue(older)
  }
  await expect(page.getByRole('region', { name: '固定費' }).getByText('家賃')).toBeVisible()
})

test('推移: グラフを押すと額の札が出て、フォーカスの枠は出ない(押せる所を持たない)', async ({ page }) => {
  await page.goto('/trend')
  const chart = page.locator('.trendchart').first()
  await expect(chart.locator('svg').first()).toBeVisible()
  await expect(page.locator('.trendchart [tabindex]:not([tabindex="-1"])')).toHaveCount(0)
  const box = (await chart.boundingBox())!
  // 帯の上・帯の無い所(額 0 の月・グラフの上の余白 = Recharts の tabindex="-1" の層)のどこを押しても、フォーカスを取らない
  for (const fy of [0.1, 0.5, 0.9]) {
    for (const fx of [0.15, 0.35, 0.6, 0.85]) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy)
      expect(await chart.evaluate((el) => el.contains(document.activeElement)), `${fx},${fy}`).toBe(false)
    }
  }
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5)
  await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText('¥')
})
