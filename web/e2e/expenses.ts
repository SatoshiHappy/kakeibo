// E2E の後片付け: 支出を今の版で消す(消す口は読んだ版 baseUpdatedAt を受ける = データと照合の表 VR の VR3)
import { expect, type Locator, type Page } from '@playwright/test'

export async function deleteExpense(page: Page, id: number, origin: string) {
  const { updatedAt } = (await (await page.request.get(`/api/expenses/${id}`)).json()) as { updatedAt: string }
  return page.request.delete(`/api/expenses/${id}?${new URLSearchParams({ baseUpdatedAt: updatedAt })}`, { headers: { origin } })
}

/** 手で入力・確かめて保存・支出を直すの商品を、下から出る小窓で直して「保存」する(行を押す = row。例 /^商品 1/・/^牛乳/) */
export async function editItem(page: Page, row: RegExp, fill: (sheet: Locator) => Promise<void>) {
  await page.getByRole('button', { name: row }).click()
  const sheet = page.locator('dialog.sheet[open]')
  await fill(sheet)
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet).toHaveCount(0)
}
