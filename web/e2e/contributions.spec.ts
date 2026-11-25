// 支払元と振込(データと照合 表 PF・表 TR・表 TD・§4.15)
import { expect, test } from '@playwright/test'

test('財布を選んだ支出は振込の画面で負担額から引かれ、振り込んだ額を記録・取り消しできる', async ({ page }, info) => {
  // 開発の利用者 1 人の負担額と振込の記録を書くので、2 つの幅で同時に走らせない
  test.skip(info.project.name !== 'iphone-17e-390', '振込は利用者 1 人の状態を書く')
  const origin = new URL((await page.goto('/'))!.url()).origin
  const me = (await (await page.request.get('/api/me')).json()) as { id: number; displayName: string }
  const wallet = `${me.displayName}の財布`
  const store = `E2E 立て替え ${crypto.randomUUID().slice(0, 6)}`
  let expenseId: number | null = null
  let thisMonth: string | null = null
  const putAmount = (fromMonth: string, contribution: number | null) =>
    page.request.put(`/api/contributions/${me.id}`, { headers: { origin, 'content-type': 'application/json' }, data: { fromMonth, contribution } })
  // 手元の D1 に前に入れた負担額があれば、なしにしてから始める(履歴の行は消せない = データと照合 §1.20)
  const start = (await (await page.request.get('/api/contributions')).json()) as { members: { userId: number; amounts: { fromMonth: string; amount: number | null }[] }[] }
  for (const a of start.members.find((m) => m.userId === me.id)!.amounts) if (a.amount !== null) await putAmount(a.fromMonth, null)
  try {
    // 手入力: 支払元は楽天カードから始まり、自分の財布を選べる
    await page.goto('/expenses/new')
    await expect(page.getByLabel('支払元').locator('option:checked')).toHaveText('楽天カード')
    await page.getByLabel('支払元').selectOption({ label: wallet })
    await page.getByLabel('店').fill(store)
    await page.getByLabel('日付').fill('2020-04-10')
    await page.getByRole('group', { name: '商品 1' }).getByLabel('額(値引のあと)').fill('300')
    const posted = page.waitForResponse((r) => r.url().endsWith('/api/expenses') && r.request().method() === 'POST')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    expenseId = ((await (await posted).json()) as { id: number }).id
    await expect(page).toHaveURL(/\/capture$/)

    // 振込のタブ: 負担額が無ければ負担額の画面へのリンクだけ
    await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /振込/ }).click()
    const panel = page.getByRole('region', { name: me.displayName })
    await panel.getByRole('link', { name: /負担額を入れる/ }).click()
    // 負担額の画面(設定から開く): 上の月の帯の月(初めは今月)に、家族の全員の負担額を並べて入れる(後始末は同じ月を「なし」に置き換える)
    await expect(page).toHaveURL(/\/contribution-amounts$/)
    thisMonth = await page.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' }).format(new Date()))
    const yearMonth = `${Number(thisMonth.slice(0, 4))}年${Number(thisMonth.slice(5, 7))}月`
    await expect(page.getByRole('heading', { level: 1 })).toContainText(yearMonth)
    const input = page.getByRole('region', { name: `${yearMonth}の負担額` }).getByLabel(new RegExp(me.displayName))
    await input.fill('1,000')
    await input.blur()
    await expect(page.getByRole('region', { name: `${yearMonth}の負担額` })).toContainText('この月から')
    // 次の月へ移ると、前の月の額が続いて見える
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('region', { name: /の負担額/ }).getByLabel(new RegExp(me.displayName))).toHaveValue('1,000')
    await expect(page.getByRole('region', { name: /の負担額/ })).toContainText(`${yearMonth}から`)
    await page.getByRole('link', { name: '設定に戻る' }).click()
    await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /振込/ }).click()
    await expect(panel.getByText(/月分の振込/)).toBeVisible()
    const before = (await (await page.request.get('/api/contributions')).json()) as { members: { userId: number; next: { amount: number } | null }[] }
    const amount = before.members.find((m) => m.userId === me.id)!.next!.amount
    expect(amount).toBeLessThanOrEqual(700) // ほかの財布の支出があればさらに引かれる
    // 立て替えは合計だけを出し、押すと内訳と明細の小窓
    await panel.getByRole('button', { name: /の立て替え/ }).click()
    const detail = page.getByRole('dialog', { name: /月分の内訳/ })
    await expect(detail.getByRole('link', { name: new RegExp(store) })).toBeVisible()
    await detail.getByRole('button', { name: '閉じる' }).click()
    await expect(detail).toBeHidden()

    // 振り込んだ額を記録する(初めの値は出した額)
    await panel.getByRole('button', { name: '振り込んだ' }).click()
    const dialog = page.getByRole('dialog', { name: /月分の振込/ })
    await expect(dialog.getByLabel('振り込んだ額(円)')).toHaveValue(Math.max(amount, 0).toLocaleString('en-US'))
    await dialog.getByLabel('振り込んだ額(円)').fill('700')
    await dialog.getByRole('button', { name: '記録する' }).click()
    await expect(dialog).toBeHidden()
    const records = panel.getByRole('list', { name: `${me.displayName}の振込の記録` })
    await expect(records.getByRole('listitem').first()).toContainText('¥700')

    // 取り消す(確かめの小窓の後)
    await records.getByRole('button', { name: '取り消す' }).click()
    await page.getByRole('dialog', { name: /振込の記録を取り消しますか/ }).getByRole('button', { name: '取り消す' }).click()
    await expect(records).toHaveCount(0)
  } finally {
    if (expenseId !== null) await page.request.delete(`/api/expenses/${expenseId}`, { headers: { origin } })
    if (thisMonth !== null) await putAmount(thisMonth, null)
  }
})
