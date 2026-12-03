// E2E の後片付け: 支出を今の版で消す(消す口は読んだ版 baseUpdatedAt を受ける = データと照合の表 VR の VR3)
import type { Page } from '@playwright/test'

export async function deleteExpense(page: Page, id: number, origin: string) {
  const { updatedAt } = (await (await page.request.get(`/api/expenses/${id}`)).json()) as { updatedAt: string }
  return page.request.delete(`/api/expenses/${id}?${new URLSearchParams({ baseUpdatedAt: updatedAt })}`, { headers: { origin } })
}
