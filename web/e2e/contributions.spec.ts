// 支払元と振込(データと照合 表 PF・表 TR・表 TD・§4.15)
import { expect, test } from '@playwright/test'
import { addMonths } from '../shared/dates'
import { currentMonth } from '../src/lib/format'
import { deleteExpense, editItem } from './expenses'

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
  type Start = { members: { userId: number; amounts: { fromMonth: string; amount: number | null }[]; payments: { month: string; createdAt: string }[] }[] }
  const start = (await (await page.request.get('/api/contributions')).json()) as Start
  const mine = start.members.find((m) => m.userId === me.id)
  if (!mine) throw new Error('開発の利用者が振込の画面の応答に無い')
  // 前の回が途中で止まって残した振込の記録は、新しい月から取り消す(取り消せるのは最後の月だけ = 表 TD の TD7)
  for (const p of mine.payments) {
    const res = await page.request.delete(`/api/contributions/${me.id}/payments/${p.month}?${new URLSearchParams({ createdAt: p.createdAt })}`, { headers: { origin } })
    expect(res.status(), `前の回の ${p.month} 分の記録を取り消す`).toBe(204)
  }
  for (const a of mine.amounts) if (a.amount !== null) await putAmount(a.fromMonth, null)
  try {
    // 手入力: 支払元は楽天カードから始まり、自分の財布を選べる
    await page.goto('/expenses/new')
    await expect(page.getByLabel('支払元').locator('option:checked')).toHaveText('楽天カード')
    await page.getByLabel('支払元').selectOption({ label: wallet })
    await page.getByLabel('店').fill(store)
    await page.getByLabel('日付').fill('2020-04-10')
    await editItem(page, /^商品 1/, (sheet) => sheet.getByLabel('額', { exact: true }).fill('300'))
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
    const input = page.getByRole('region', { name: `${yearMonth}の負担額` }).getByLabel(new RegExp(me.displayName))
    await input.fill('1,000')
    await input.blur()
    await expect(page.getByRole('region', { name: `${yearMonth}の負担額` })).toContainText('この月から')
    // 次の月へ移ると、前の月の額が続いて見える
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(page.getByRole('region', { name: /の負担額/ }).getByLabel(new RegExp(me.displayName))).toHaveValue('1,000')
    await expect(page.getByRole('region', { name: /の負担額/ })).toContainText(`${yearMonth}から`)
    // もしもの時のお金(§1.26。表 TD の TD13・TD14): 入れて離れると保存し、空は 0。読めない値は誤りを出し、月を移らない
    const emergency = page.getByRole('textbox', { name: /もしもの時のお金/ })
    const emergencyOf = async () => ((await (await page.request.get('/api/contributions')).json()) as { emergencyFund: number }).emergencyFund
    await emergency.fill('200,000')
    await emergency.blur()
    await expect.poll(emergencyOf).toBe(200000)
    await emergency.fill('abc')
    await expect(page.getByRole('region', { name: /の負担額/ })).toBeVisible()
    const monthBefore = await page.getByRole('heading', { level: 1 }).textContent()
    await page.getByRole('button', { name: '前の月' }).click()
    await expect(page.getByRole('alert')).toContainText('もしもの時のお金')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(monthBefore!)
    await emergency.fill('')
    await emergency.blur()
    await expect.poll(emergencyOf).toBe(0)
    await page.getByRole('link', { name: '設定に戻る' }).click()
    await page.getByRole('navigation', { name: '画面の切り替え' }).getByRole('link', { name: /振込/ }).click()
    // 月ごとのカード(表 TM の TM3): 開いたときの月 = 次に記録する月。振り込む額と内訳を直接出す(記録の前はバッジを出さない)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${yearMonth}分`)
    await expect(panel.getByText('振り込む額', { exact: true })).toBeVisible()
    await expect(panel.getByText('負担額', { exact: true })).toBeVisible()
    await expect(panel.getByText(/振込済み/)).toHaveCount(0)
    const before = (await (await page.request.get('/api/contributions')).json()) as { members: { userId: number; next: { amount: number } | null }[] }
    const amount = before.members.find((m) => m.userId === me.id)!.next!.amount
    expect(amount).toBeLessThanOrEqual(700) // ほかの財布の支出があればさらに引かれる
    // 立て替えの行を押すと、カードの中で一覧が開く
    const advances = panel.getByRole('list', { name: `${me.displayName}の立て替え` })
    await expect(advances).toBeHidden()
    await panel.locator('summary').click()
    await expect(advances.getByRole('link', { name: new RegExp(store) })).toBeVisible()

    // 振り込んだ額を記録する(初めの値は出した額)。記録した後も同じ月にとどまり、記録の行(TM1)になる
    await panel.getByRole('button', { name: '振り込んだ' }).click()
    const dialog = page.getByRole('dialog', { name: /月分の振込/ })
    await expect(dialog.getByLabel('振り込んだ額(円)')).toHaveValue(Math.max(amount, 0).toLocaleString('en-US'))
    await dialog.getByLabel('振り込んだ額(円)').fill('700')
    // 表 CB: 初めての記録か(firstRecord)は口が決める(結合テスト)。手元の DO には前の回の印が残るので、ここでは応答の値を決めて画面の出し分けを確かめる
    const celebration = page.locator('.celebrate')
    const announced = page.getByRole('status').filter({ hasText: '目指せ！けっこん貯金！！' })
    const firstRecordIs = (value: boolean) =>
      page.route('**/api/contributions/*/payments', async (route) => {
        const res = await route.fetch()
        await route.fulfill({ response: res, json: { ...(await res.json()), firstRecord: value } })
      })
    await firstRecordIs(true)
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toBeHidden()
    // CB2: お祝いを出し(読み上げもする)、少しして自分で消える(§4.15)
    await expect(celebration).toBeVisible()
    await expect(celebration.locator('.front')).toHaveText('目指せ！けっこん貯金！！')
    await expect(announced).toHaveCount(1)
    await expect(celebration).toBeHidden({ timeout: 6000 })
    await expect(announced).toHaveCount(0)
    await page.unroute('**/api/contributions/*/payments')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${yearMonth}分`)
    await expect(panel.getByText(/振込済み/)).toBeVisible()
    await expect(panel.getByText('振り込んだ額', { exact: true })).toBeVisible()
    await expect(panel.getByText('¥700', { exact: true })).toBeVisible()
    // 次の月へ進むと、次に記録する月(TM3)
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(panel.getByRole('button', { name: '振り込んだ' })).toBeVisible()
    await page.getByRole('button', { name: '前の月' }).click()

    // 取り消す(確かめの小窓の後)と、振り込む額に戻る
    await panel.getByRole('button', { name: '記録を消す' }).click()
    await page.getByRole('dialog', { name: /振込の記録を消しますか/ }).getByRole('button', { name: '消す', exact: true }).click()
    await expect(panel.getByRole('button', { name: '振り込んだ' })).toBeVisible()
    await expect(panel.getByText(/振込済み/)).toHaveCount(0)

    // CB3: 取り消して入れ直した同じ月分(口が firstRecord: false)では出さない。お祝いは真ん中を押しても閉じる(CB2 をもう一度)
    await firstRecordIs(false)
    await panel.getByRole('button', { name: '振り込んだ' }).click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(panel.getByText(/振込済み/)).toBeVisible()
    await expect(celebration).toBeHidden()
    await expect(announced).toHaveCount(0)
    await page.unroute('**/api/contributions/*/payments')
    await panel.getByRole('button', { name: '記録を消す' }).click()
    await page.getByRole('dialog', { name: /振込の記録を消しますか/ }).getByRole('button', { name: '消す', exact: true }).click()
    await firstRecordIs(true)
    await panel.getByRole('button', { name: '振り込んだ' }).click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await expect(celebration).toBeVisible()
    await celebration.locator('.title').dispatchEvent('click') // 動いている間も押せる(止まるのを待たない)
    await expect(celebration).toBeHidden()
    await page.unroute('**/api/contributions/*/payments')
    await panel.getByRole('button', { name: '記録を消す' }).click()
    await page.getByRole('dialog', { name: /振込の記録を消しますか/ }).getByRole('button', { name: '消す', exact: true }).click()
    await expect(panel.getByRole('button', { name: '振り込んだ' })).toBeVisible()
  } finally {
    if (expenseId !== null) await deleteExpense(page, expenseId, origin)
    if (thisMonth !== null) await putAmount(thisMonth, null)
  }
})

test('表 TM の注: 開いたときの月は端末に残った応答でなく最新の応答で決め、読み込みの前に月を移したらその月にとどまる', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-17e-390', '振込は利用者 1 人の状態を書く')
  const origin = new URL((await page.goto('/'))!.url()).origin
  const me = (await (await page.request.get('/api/me')).json()) as { id: number }
  const headers = { origin, 'content-type': 'application/json' }
  type Members = { members: { userId: number; amounts: { fromMonth: string; amount: number | null }[]; payments: { month: string; createdAt: string }[] }[] }
  const mine = async () => ((await (await page.request.get('/api/contributions')).json()) as Members).members.find((m) => m.userId === me.id)!
  const putAmount = (fromMonth: string, contribution: number | null) => page.request.put(`/api/contributions/${me.id}`, { headers, data: { fromMonth, contribution } })
  const undoLatest = async () => {
    const p = (await mine()).payments[0]
    if (p) await page.request.delete(`/api/contributions/${me.id}/payments/${p.month}?${new URLSearchParams({ createdAt: p.createdAt })}`, { headers: { origin } })
  }
  for (const a of (await mine()).amounts) if (a.amount !== null) await putAmount(a.fromMonth, null)
  const thisMonth = currentMonth()
  const next = addMonths(thisMonth, 1)
  const label = (m: string) => `${Number(m.slice(0, 4))}年${Number(m.slice(5, 7))}月分`
  const title = page.getByRole('heading', { level: 1 })
  // 端末に残った応答(idb-keyval の既定の置き場。src/lib/query.ts の persister)
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<string>((ok) => {
          const db = indexedDB.open('keyval-store')
          db.onsuccess = () => {
            const get = db.result.transaction('keyval').objectStore('keyval').get('kakeibo-query')
            get.onsuccess = () => ok(JSON.stringify(get.result ?? null))
          }
        }),
    )
  // 振込の口の応答を止めておく門(開き直したとき、端末に残った応答で先に描かせる)
  const hold = async () => {
    let open = () => {}
    const gate = new Promise<void>((r) => (open = r))
    await page.route('**/api/contributions', async (route) => (await gate, route.continue()))
    return open
  }
  try {
    await putAmount(thisMonth, 1000)
    await page.goto('/contributions')
    await expect(title).toHaveText(label(thisMonth))
    // 端末に応答が残るのを待つ(書き込みは間を空けてまとめて行われる)
    await expect.poll(stored).toContain('"payments":[]')

    // ほかの端末が今月分を記録した → 開き直すと、初めは端末の応答(今月)、読み終えると最新(次に記録するのは来月)
    expect((await page.request.post(`/api/contributions/${me.id}/payments`, { headers, data: { month: thisMonth, paid: 1000 } })).status()).toBe(200)
    let open = await hold()
    await page.reload()
    await expect(title).toHaveText(label(thisMonth))
    open()
    await expect(title).toHaveText(label(next))
    await page.unroute('**/api/contributions')

    // ほかの端末が取り消した(最新は今月)→ 開き直して、読み終える前に ‹ › で月を移すと、移した月(来月)にとどまる
    await expect.poll(stored).toContain(`"payments":[{"month":"${thisMonth}"`)
    await undoLatest()
    open = await hold()
    await page.reload()
    await expect(title).toHaveText(label(next))
    await page.getByRole('button', { name: '前の月' }).click()
    await expect(title).toHaveText(label(thisMonth))
    await page.getByRole('button', { name: '次の月' }).click()
    await expect(title).toHaveText(label(next))
    const fetched = page.waitForResponse((r) => r.url().endsWith('/api/contributions'))
    open()
    await fetched
    // 最新の応答(次に記録するのは今月)が来ても、移した月のまま(TM5 を出す)
    await expect(page.getByText(`${Number(thisMonth.slice(5, 7))}月分の振込がまだです`)).toBeVisible()
    await expect(title).toHaveText(label(next))
  } finally {
    await page.unroute('**/api/contributions')
    await undoLatest()
    await putAmount(thisMonth, null)
  }
})
