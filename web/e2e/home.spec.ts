// ホーム(見た目.md §6。正のモック = docs/work/2026120302_ホームの見た目とToDo/outputs/モック_ホーム.html)と家族の ToDo(要求.md「家族の ToDo」)。
// 表示は開発の DO のデータによらず、同じ時点の API の応答と表 H・表 TH に合うことを確かめる。ずれの検知(見た目.md §7)の写真の比べもここ
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { sheetHand } from './sheet'
import { homeRows } from '../src/lib/itemCategories'
import { currentMonth, yen } from '../src/lib/format'
import { heroView } from '../src/lib/hero'
import type { HomeResponse } from '../src/lib/home'
import { accountRows } from '../src/lib/account'

const ORIGIN = { origin: `http://127.0.0.1:${process.env.DEV_PORT ?? 5173}` }
const thisMonthName = () => `${Number(currentMonth().slice(5, 7))}月`

test('今月の面・予算の行・ほか・固定費・へそくり・ToDo が、API の応答から表 TH・表 H で出した値と合う', async ({ page }) => {
  // 並んで走る E2E が同じ手元の DO に支出を書くので、読んでから画面を出すまでに変わったら読み直してやり直す
  await expect(async () => {
    const data = (await (await page.request.get(`/api/home?month=${currentMonth()}`)).json()) as HomeResponse
    const rows = homeRows(data.itemCategories)
    const hero = heroView({ used: rows.variableTotal, budget: rows.budgetTotal, isCurrent: true, monthName: thisMonthName() })
    await page.goto('/')
    const quick = { timeout: 5_000 }
    const top = page.getByRole('region', { name: '今月' })
    await expect(top.locator('.httl')).toHaveText(hero.title, quick)
    await expect(top.locator('.rest .num')).toHaveText(yen(hero.amount), quick)
    const budget = page.getByRole('region', { name: '予算' })
    await expect(budget.locator('.brow .name')).toHaveText([...rows.budgetRows.map((r) => r.name), ...(rows.other ? ['ほか'] : [])], quick)
    if (rows.fixed) await expect(budget.locator('.fixed-row')).toContainText(yen(rows.fixed.amount), quick)
    await expect(page.getByRole('navigation', { name: '要確認' }).locator('.link-row b')).toHaveText(new RegExp(`^${data.reviewCount}(\\D|$)`), quick)
    const card = page.getByRole('region', { name: 'へそくり' })
    if (data.account === null) await expect(card.getByRole('button', { name: '残高を入れる' })).toBeVisible(quick)
    else {
      await expect(card.locator('.hes b')).toHaveText(yen(data.account.hesokuri), quick)
      await expect(card.locator('dd')).toHaveCount(accountRows(data.account).length, quick)
    }
  }).toPass({ timeout: 60_000 })
})

test('前の月へ移ると月が URL に入り、題は「{月}に残ったのは」で、へそくりを出さない。次の月へ戻ると今月。今月より先へは進めない', async ({ page }) => {
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    const itemCategories = [{ itemCategoryId: 1, name: '食費', kind: 'variable', amount: 1000, budget: 5000 }]
    await route.fulfill({ response: res, json: { ...(await res.json()), itemCategories } })
  })
  await page.goto('/')
  const next = page.getByRole('button', { name: '次の月' })
  await expect(next).toBeDisabled()
  await page.getByRole('button', { name: '前の月' }).click()
  await expect(page).toHaveURL(/\?month=\d{4}-\d{2}$/)
  await expect(page.locator('.httl')).toHaveText(/^\d{1,2}月に残ったのは$/)
  await expect(page.getByRole('region', { name: 'へそくり' })).toHaveCount(0)
  await next.click()
  await expect(page).toHaveURL(/\/$/)
})

test('URL で先の月を渡しても今月を出す(画面の月は今月で止まる)', async ({ page }) => {
  await page.goto('/?month=2099-01')
  await expect(page.locator('.month-row b')).toHaveText(thisMonthName())
})

test('へそくり: 負なら赤、結婚資金に足りなければその額を出す(表 AB の AB3・AB4)。内訳はその場で開く', async ({ page }) => {
  const account = { balance: { recordedOn: '2026-11-20', amount: 50000 }, emergency: 0, wedding: 75000, fixed: 0, cardUnbilled: 0, receivable: 0, reserved: 0, budgetRest: 0, hesokuri: -25000, weddingShortage: 25000 }
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), account } })
  })
  await page.goto('/')
  const card = page.getByRole('region', { name: 'へそくり' })
  await expect(card.locator('.hes b')).toHaveText(yen(-25000))
  await expect(card.locator('.hes b')).toHaveClass(/\bbad\b/)
  await expect(card.getByText(`結婚資金に ${yen(25000)} 足りません`)).toBeVisible()
  await card.getByText('内訳', { exact: true }).click()
  const rows = card.locator('dl')
  await expect(rows.getByText('口座残高')).toBeVisible()
  await expect(rows.getByRole('button', { name: '口座残高の計算式' })).toHaveCount(0)
  await rows.getByRole('button', { name: '固定費の計算式' }).click()
  await expect(page.getByRole('note', { name: '固定費の計算式' })).toContainText('固定費 = ')
  await page.keyboard.press('Escape')
  await card.getByRole('button', { name: 'へそくりの計算式' }).click()
  await expect(page.getByRole('note', { name: 'へそくりの計算式' })).toContainText('へそくり = 口座残高 − もしもの時のお金')
})

test('へそくり: 残高を入れると、今日の残高からへそくりを出す(表 AD の AD1)', async ({ page }) => {
  await page.goto('/')
  const card = page.getByRole('region', { name: 'へそくり' })
  await card.getByRole('button', { name: '残高を入れる' }).click()
  const dialog = page.getByRole('dialog', { name: '残高を入れる' })
  await dialog.getByLabel('残高(円)').fill('1,234,567')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(card.locator('.hes b')).toBeVisible()
  await expect(card.getByText(/の残高から/)).toBeVisible()
})

// ---- 家族の ToDo ----

const todoCard = (page: Page) => page.getByRole('region', { name: '家族の ToDo' })

test('ToDo を足す(カテゴリ・優先)→ 優先は上に出る → 完了にすると取り消し線で「完了」へ → 戻す → 直す → 消す', async ({ page }, info) => {
  const title = `E2E ${info.project.name} ${Date.now()}`
  await page.goto('/')
  const card = todoCard(page)
  await expect(card.getByRole('button', { name: '買い物だけ出す' })).toHaveAttribute('aria-pressed', 'true')
  await card.getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await sheet.getByLabel('やること').fill(title)
  await sheet.getByText('家事', { exact: true }).click()
  await sheet.getByRole('switch', { name: '優先' }).check()
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet).toBeHidden()
  // 表 TG の TG3: 買い物で絞り込んだまま家事を足すと、絞り込みを外す(足したものが隠れない)
  await expect(card.getByRole('button', { name: '買い物だけ出す' })).toHaveAttribute('aria-pressed', 'false')
  // 表 TO の 1: 優先の印があるものが先(開発のデータに優先の ToDo があっても、最初のページに出る)
  const row = card.locator('.dashlist li').filter({ hasText: title })
  await expect(row).toBeVisible()
  await expect(row.locator('.pri')).toHaveText('優先')
  await expect(row.locator('.cat')).toHaveAttribute('data-cat', 'chore')
  // 完了にする: 取り消し線を見せてから「完了」へ移る
  await row.getByRole('checkbox', { name: `${title}を完了` }).check()
  await expect(row.locator('.ttext')).toHaveCSS('text-decoration-line', 'line-through')
  await expect(card.locator('.dashlist:not(.donelist) li').filter({ hasText: title })).toHaveCount(0)
  await card.getByRole('button', { name: /^完了 \d+ 件/ }).click()
  const done = card.locator('.donelist li').filter({ hasText: title })
  await expect(done.locator('.ttext')).toHaveCSS('text-decoration-line', 'line-through')
  // 戻す
  // 押した時点で一覧へ戻す(前の保存の読み直しと重なると一度ちらつくので、状態は最後の形で確かめる)
  await done.getByRole('checkbox').click()
  await expect(card.locator('.dashlist:not(.donelist) li').filter({ hasText: title })).toBeVisible()
  // 直す(完了したら知らせる人は出さない = 足すときだけ)
  await card.getByRole('button', { name: `${title}を直す` }).click()
  const edit = page.getByRole('dialog', { name: 'ToDo を直す' })
  await expect(edit.getByRole('switch', { name: '完了時に通知' })).toHaveCount(0)
  await edit.getByLabel('やること').fill(`${title} 直した`)
  await edit.getByRole('button', { name: '保存' }).click()
  await expect(card.getByRole('button', { name: `${title} 直したを直す` })).toBeVisible()
  // 消す(確かめずに消える)
  await card.getByRole('button', { name: `${title} 直したを直す` }).click()
  await page.getByRole('dialog', { name: 'ToDo を直す' }).getByRole('button', { name: 'この ToDo を消す' }).click()
  await expect(card.getByText(`${title} 直した`)).toHaveCount(0)
  await page.reload()
  await expect(todoCard(page).getByText(`${title} 直した`)).toHaveCount(0)
})

test('ToDo のシートは開いても入力欄に合わせない(キーボードを出さない)。つまみと題を 80px 以上引くと閉じ、短く引いたら戻る。引く途中に閉じても次はずれない。シートの余白を押しても閉じず、外を押すと閉じる', async ({ page }) => {
  await fixedTodos(page)
  await page.goto('/')
  await todoCard(page).getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByLabel('やること')).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('DIALOG')
  const { head, settle, released, pull } = sheetHand(page, sheet)
  await pull(40)
  await expect(sheet).toBeVisible()
  await expect(sheet).not.toHaveAttribute('style', /translate/)
  await pull(150)
  await expect(sheet).toBeHidden()
  // 引いている途中に閉じても(Esc)、次に開いたシートはずれずに出る
  await todoCard(page).getByRole('button', { name: 'ToDo を追加' }).click()
  const box = await head.boundingBox()
  if (!box) throw new Error('つかむ所が無い')
  await page.mouse.move(box.x + box.width / 2, box.y + 8)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 58, { steps: 4 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(sheet).toBeHidden()
  await todoCard(page).getByRole('button', { name: 'ToDo を追加' }).click()
  await expect(sheet).toBeVisible()
  await expect(sheet).not.toHaveAttribute('style', /translate/)
  // つかむ所で押して上へ引き、シートの外で離しても閉じない(引いた後のクリックを捨てる)
  await settle()
  const h1 = await head.boundingBox()
  if (!h1) throw new Error('つかむ所が無い')
  await page.mouse.move(h1.x + h1.width / 2, h1.y + 8)
  await page.mouse.down()
  await page.mouse.move(h1.x + h1.width / 2, Math.max(2, h1.y - 30), { steps: 4 })
  await page.mouse.up()
  await released()
  await expect(sheet).toBeVisible()
  // シートの中の余白(左の端)を押しても閉じない。シートの外(上の暗い所)を押すと閉じる
  const s = await sheet.boundingBox()
  if (!s) throw new Error('シートが無い')
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.tagName, [s.x + 4, s.y + s.height / 2])).toBe('DIALOG')
  await page.mouse.click(s.x + 4, s.y + s.height / 2)
  await expect(sheet).toBeVisible()
  await page.mouse.click(s.x + s.width / 2, Math.max(2, s.y - 20))
  await expect(sheet).toBeHidden()
  // OS が引くのを取り消したら(pointercancel)、80px 以上引いていても閉じずに戻る(最後に置く: 作った取り消しの後は、本物の指の離しが画面に届かないことがある)
  await todoCard(page).getByRole('button', { name: 'ToDo を追加' }).click()
  await expect(sheet).toBeVisible()
  await settle()
  const h2 = await head.boundingBox()
  if (!h2) throw new Error('つかむ所が無い')
  await page.mouse.move(h2.x + h2.width / 2, h2.y + 8)
  await page.mouse.down()
  await page.mouse.move(h2.x + h2.width / 2, h2.y + 128, { steps: 4 })
  await head.dispatchEvent('pointercancel', { pointerId: 1, clientX: h2.x + h2.width / 2, clientY: h2.y + 128, bubbles: true })
  await expect(sheet).not.toHaveAttribute('style', /translate/)
  await page.mouse.up()
  await expect(sheet).toBeVisible()
})

test('足した直後で保存の返事が来るまでの行は、完了にも直すにも押せない(仮の id で送らない)', async ({ page }, info) => {
  const title = `E2E 保存中 ${info.project.name} ${Date.now()}`
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/api/todos', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    await route.fallback()
  })
  await page.goto('/')
  const card = todoCard(page)
  await card.getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await sheet.getByLabel('やること').fill(title)
  await sheet.getByRole('switch', { name: '優先' }).check()
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  const row = card.locator('.dashlist li').filter({ hasText: title })
  await expect(row).toHaveAttribute('aria-busy', 'true')
  await expect(row.getByRole('checkbox', { name: `${title}を完了` })).toBeDisabled()
  await expect(row.getByRole('button', { name: `${title}を直す` })).toBeDisabled()
  release()
  await expect(row.getByRole('checkbox', { name: `${title}を完了` })).toBeEnabled()
  await expect(row).not.toHaveAttribute('aria-busy')
  // 後片付け
  await row.getByRole('button', { name: `${title}を直す` }).click()
  await page.getByRole('dialog', { name: 'ToDo を直す' }).getByRole('button', { name: 'この ToDo を消す' }).click()
  await expect(card.getByText(title)).toHaveCount(0)
})

/** 決まった ToDo の応答(絞り込み・ページ・写真の比べ) */
const FIXED_TODOS: HomeResponse['todos'] = [
  { id: 1, title: '保険の書類を出す', category: 'paper', dueOn: '2026-12-02', priority: false, memo: null, createdAt: '2026-11-28T01:00:00Z', doneAt: null, notifyTo: [] },
  { id: 2, title: '年賀状の住所を集める', category: 'paper', dueOn: '2026-12-15', priority: false, memo: null, createdAt: '2026-12-01T01:00:00Z', doneAt: null, notifyTo: [1, 2] },
  { id: 7, title: '車の点検を予約する', category: 'out', dueOn: '2026-12-15', priority: true, memo: null, createdAt: '2026-12-02T01:00:00Z', doneAt: null, notifyTo: [] },
  { id: 6, title: '牛乳も買ってきて', category: 'shop', dueOn: null, priority: true, memo: null, createdAt: '2026-12-03T01:00:00Z', doneAt: null, notifyTo: [1] },
  { id: 3, title: 'エアコンのフィルターを掃除する', category: 'chore', dueOn: null, priority: false, memo: null, createdAt: '2026-11-20T01:00:00Z', doneAt: null, notifyTo: [] },
  { id: 8, title: '電気代の明細を見る', category: 'paper', dueOn: '2026-12-20', priority: false, memo: null, createdAt: '2026-12-02T02:00:00Z', doneAt: null, notifyTo: [] },
  { id: 9, title: '加湿器のフィルターを買う', category: 'shop', dueOn: null, priority: false, memo: null, createdAt: '2026-12-01T02:00:00Z', doneAt: null, notifyTo: [] },
  { id: 4, title: 'ゴミの日のカレンダーを貼る', category: 'chore', dueOn: null, priority: false, memo: null, createdAt: '2026-11-15T01:00:00Z', doneAt: '2026-12-03T00:00:00Z', notifyTo: [] },
]
const FIXED_MEMBERS: HomeResponse['members'] = [
  { id: 1, name: '夫', isMe: false, canNotify: true },
  { id: 2, name: '妻', isMe: true, canNotify: true },
]
// 決まった応答に差し替えた読みが、テストの終わりに閉じたページで走って落ちないように外す
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

async function fixedTodos(page: Page) {
  await page.route('**/api/home?*', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), todos: FIXED_TODOS, members: FIXED_MEMBERS } })
  })
}

test('表 TO・表 TP: 優先 → 期限 → 足した順に並び、6 件以上は 5 件ずつのページ。通知の行と期限の札を出す', async ({ page }) => {
  await fixedTodos(page)
  await page.clock.setFixedTime(new Date('2026-12-03T10:00:00+09:00'))
  await page.goto('/')
  const card = todoCard(page)
  await card.getByRole('button', { name: '買い物だけ出す' }).click() // 開いたときの買い物の絞り込みを外す
  const pages = card.locator('.pager > ul')
  await expect(pages).toHaveCount(2)
  await expect(pages.nth(0).locator('.ttext')).toHaveText(['車の点検を予約する', '牛乳も買ってきて', '保険の書類を出す', '年賀状の住所を集める', '電気代の明細を見る'])
  await expect(pages.nth(1).locator('.ttext')).toHaveText(['エアコンのフィルターを掃除する', '加湿器のフィルターを買う'])
  await expect(card.getByText('完了時に夫に通知')).toBeVisible()
  await expect(card.getByText('完了時に夫・妻に通知')).toBeVisible()
  await expect(card.locator('.due.over')).toHaveText('12/2(水)')
})

test('完了時に通知: 足すときだけ選べ、既定は自分(受け取れる人だけ)。選んだ人を口に送る', async ({ page }) => {
  await fixedTodos(page)
  let sent: unknown = null
  await page.route('**/api/todos', async (route) => {
    sent = route.request().postDataJSON()
    await route.fulfill({ status: 201, json: { id: 100 } })
  })
  await page.goto('/')
  const card = todoCard(page)
  await card.getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await sheet.getByLabel('やること').fill('洗剤')
  await expect(sheet.getByRole('checkbox', { name: /妻/ })).toHaveCount(0) // 知らせないときは選ぶ所を出さない
  await sheet.getByRole('switch', { name: '完了時に通知' }).check()
  await expect(sheet.getByRole('checkbox', { name: '妻(自分)' })).toBeChecked()
  await expect(sheet.getByRole('checkbox', { name: '夫' })).not.toBeChecked()
  await sheet.getByRole('checkbox', { name: '夫' }).check()
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect.poll(() => sent).toMatchObject({ title: '洗剤', notifyTo: [1, 2] })
})

test('完了時に通知: 家族の誰も受け取れないときは選べず、保存すると設定の画面へ案内する(何も送らない)', async ({ page }) => {
  await page.route('**/api/home?**', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), todos: FIXED_TODOS, members: FIXED_MEMBERS.map((m) => ({ ...m, canNotify: false })) } })
  })
  let posted = false
  await page.route('**/api/todos', async (route) => {
    posted = true
    await route.fulfill({ status: 201, json: { id: 100 } })
  })
  await page.goto('/')
  await todoCard(page).getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await sheet.getByLabel('やること').fill('洗剤')
  await sheet.getByRole('switch', { name: '完了時に通知' }).check()
  await expect(sheet.getByRole('checkbox', { name: '妻(自分)' })).toBeDisabled()
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet.getByRole('alert')).toHaveText('通知を受け取れる人がいません。設定の画面の「通知を受け取る」をオンにしてください。')
  expect(posted).toBe(false)
})

test('設定の画面に「通知を受け取る」の行がある(この iPhone の通知の受け取り。受け取れない端末では押せず、わけを出す)', async ({ page }) => {
  await page.goto('/settings')
  const sw = page.getByRole('switch', { name: '通知を受け取る' })
  await expect(sw).toBeVisible()
  // 端末の状態を読むまでは押せない。読んだ後は、押せるか、押せないわけが出る
  const note = page.getByText('通知は、ホーム画面に追加したアプリで使えます。')
  await expect(async () => expect((await sw.isEnabled()) || (await note.isVisible())).toBe(true)).toPass()
})

test('ToDo のページの並びは焦点が戻っても枠を出さない(中の行が自分の印を出す。iPhone の Safari は触れた並びに焦点を置き、小窓が閉じると戻る)', async ({ page }) => {
  await fixedTodos(page)
  await page.goto('/')
  const card = todoCard(page)
  await card.getByRole('button', { name: '買い物だけ出す' }).click()
  const pager = card.locator('.pager')
  // iPhone の Safari が触れた並びに焦点を置くのを作る(Linux の WebKit は横に流れる並びに焦点を置かない)。キーで焦点を動かした後なので焦点の印(:focus-visible)が当たる(WebKit は Shift だけではキーの操作とみなさない)
  await page.keyboard.press('Tab')
  await pager.evaluate((el: HTMLElement) => {
    el.tabIndex = -1
    el.focus()
  })
  expect(await pager.evaluate((el) => [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle])).toEqual([true, 'none'])
})

test('表 TF: 開いたときは買い物で絞り込み、アイコンで 1 つだけ絞り込み、もう一度押すと外れる。絞り込み中に足すとそのカテゴリから始まる', async ({ page }) => {
  await fixedTodos(page)
  await page.goto('/')
  const card = todoCard(page)
  const shop = card.getByRole('button', { name: '買い物だけ出す' })
  await expect(shop).toHaveAttribute('aria-pressed', 'true')
  await expect(card.getByRole('button', { name: 'その他だけ出す' })).toHaveAttribute('aria-pressed', 'false')
  await expect(card.locator('.dashlist:not(.donelist) .ttext')).toHaveText(['牛乳も買ってきて', '加湿器のフィルターを買う'])
  await expect(card.getByRole('button', { name: /^完了/ })).toHaveCount(0)
  await card.getByRole('button', { name: 'ToDo を追加' }).click()
  await expect(page.getByRole('dialog', { name: 'ToDo を追加する' }).getByRole('radio', { name: '買い物' })).toBeChecked()
  await page.getByRole('dialog', { name: 'ToDo を追加する' }).getByRole('button', { name: 'やめる' }).click()
  await card.getByRole('button', { name: 'おでかけだけ出す' }).click()
  await expect(card.locator('.empty')).toHaveCount(0)
  await card.getByRole('button', { name: '家事だけ出す' }).click()
  await expect(card.getByRole('button', { name: '完了 1 件 ﹀' })).toBeVisible()
  await card.getByRole('button', { name: '家事だけ出す' }).click()
  await expect(card.getByRole('button', { name: '家事だけ出す' })).toHaveAttribute('aria-pressed', 'false')
  await expect(card.locator('.pager > ul')).toHaveCount(2)
})

test('ほかの家族が足した ToDo は、開いている画面に読み込み直さずに出る(リアルタイム)', async ({ page, request }, info) => {
  const title = `E2E 別の端末 ${info.project.name} ${Date.now()}`
  await page.goto('/')
  await expect(todoCard(page)).toBeVisible()
  // つながるのを待つ(知らせが来る前に足すと、見えたときの読み直しまで出ない)
  await page.waitForTimeout(1500)
  const res = await request.post('/api/todos', { headers: ORIGIN, data: { title, category: 'shop', dueOn: null, priority: true, notifyTo: [] } })
  expect(res.status()).toBe(201)
  const { id } = (await res.json()) as { id: number }
  await expect(todoCard(page).getByText(title)).toBeVisible({ timeout: 10_000 })
  await request.delete(`/api/todos/${id}`, { headers: ORIGIN })
  await expect(todoCard(page).getByText(title)).toHaveCount(0, { timeout: 10_000 })
})

test('知らせの WebSocket が切れてつなぎ直したら読み直す(切れている間にほかの家族が足した ToDo も出る)', async ({ page, request }, info) => {
  const title = `E2E 切れている間 ${info.project.name} ${Date.now()}`
  // 画面の今のつながり(開発は React の StrictMode で一度つなぎ直すので、閉じていないもの)。drop の間はサーバーからの知らせを画面に渡さない
  const open = new Set<WebSocketRoute>()
  let drop = false
  let connections = 0
  await page.routeWebSocket(/\/api\/live$/, (ws) => {
    connections += 1
    open.add(ws)
    const server = ws.connectToServer()
    // onClose を置くと画面の側の閉じはサーバーへ渡らないので、自分で閉じる(DO につながりを残さない)
    ws.onClose(() => {
      open.delete(ws)
      void server.close()
    })
    server.onMessage((m) => {
      if (!drop) ws.send(m)
    })
  })
  await page.goto('/')
  await expect(todoCard(page)).toBeVisible()
  await expect.poll(() => open.size).toBe(1)
  const [current] = [...open]
  const before = connections
  // 足した知らせを落とす(切れている間に足したのと同じ)→ 画面の側を切る → つなぎ直したら読み直して出る
  drop = true
  const res = await request.post('/api/todos', { headers: ORIGIN, data: { title, category: 'shop', dueOn: null, priority: true, notifyTo: [] } })
  expect(res.status()).toBe(201)
  const { id } = (await res.json()) as { id: number }
  await expect(todoCard(page).getByText(title)).toHaveCount(0)
  await current!.close()
  drop = false
  await expect.poll(() => connections, { timeout: 10_000 }).toBe(before + 1)
  await expect(todoCard(page).getByText(title)).toBeVisible({ timeout: 10_000 })
  await request.delete(`/api/todos/${id}`, { headers: ORIGIN })
})

// ---- ずれの検知(見た目.md §7) ----

/** 承認したモックと同じ例のデータ(写真の比べ) */
const LOOK: HomeResponse = {
  month: '2026-12',
  itemCategories: [
    { itemCategoryId: 1, name: '食費', kind: 'variable', amount: 28400, budget: 60000 },
    { itemCategoryId: 2, name: '日用品', kind: 'variable', amount: 8120, budget: 15000 },
    { itemCategoryId: 3, name: 'おやつ', kind: 'variable', amount: 4300, budget: 4000 },
    { itemCategoryId: 4, name: '外食', kind: 'variable', amount: 7500, budget: 20000 },
    { itemCategoryId: 5, name: '医療', kind: 'variable', amount: 2000, budget: null },
    { itemCategoryId: 6, name: '未分類', kind: 'variable', amount: 1200, budget: null },
    { itemCategoryId: 7, name: '家賃', kind: 'fixed', amount: 86400, budget: null },
  ],
  draftCount: 0,
  reviewCount: 1,
  account: { balance: { recordedOn: '2026-12-01', amount: 412000 }, emergency: 150000, wedding: 120000, fixed: 86400, cardUnbilled: 48320, receivable: 120000, reserved: 10000, budgetRest: 77680, hesokuri: 39600, weddingShortage: 0 },
  todos: FIXED_TODOS,
  members: FIXED_MEMBERS,
}

test('ずれの検知: 押す所は 44px 以上・ボタンは 4 種(と行・絞り込み)・波は 1 つ・横にはみ出さない', async ({ page }) => {
  await page.route('**/api/home?*', (route) => route.fulfill({ json: LOOK }))
  await page.goto('/')
  await expect(todoCard(page)).toBeVisible()
  const small = await page.locator('.home').evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>('a, button, label.tcheck, .pchip, summary')]
      .filter((e) => e.offsetParent !== null)
      .map((e) => ({ name: e.getAttribute('aria-label') ?? e.textContent?.trim() ?? e.className, box: e.getBoundingClientRect() }))
      .filter((x) => x.box.height < 44 || x.box.width < 44)
      .map((x) => x.name),
  )
  expect(small).toEqual([])
  // ボタンの種類(見た目.md §5: 主・控えめ・字・アイコン)と、ToDo の行・絞り込み・計算式の i
  const kinds = ['pbtn', 'softbtn', 'textbtn', 'iconbtn', 'tbody', 'fbtn', 'cancel', 'del-btn', 'infotip']
  const odd = await page.locator('.home').evaluate(
    (root, allowed) => [...root.querySelectorAll('button')].filter((b) => !allowed.some((k) => b.classList.contains(k))).map((b) => b.outerHTML.slice(0, 80)),
    kinds,
  )
  expect(odd).toEqual([])
  // 波は背景で描く(切り抜きにしない = iOS 26 の上の端のぼかし。2026-12-04)。見えているものだけ数える(閉じたメンテナンスの小窓の波は数えない)
  const waves = await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.checkVisibility() && /radial-gradient/.test(getComputedStyle(e).backgroundImage)).length)
  expect(waves).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
})

test('ずれの検知: ホームの写真が承認した写真と同じ(iPhone 17 の幅。写真を書き換えるのは利用者が新しいモックを承認したときだけ)', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-17-402', '写真は iPhone 17 の幅の 1 枚だけで比べる')
  // 字の描き方は環境で変わるので、撮るのも比べるのも決まったコンテナ(npm run e2e:look・CI の e2e-look)だけで行う(手元と CI の字の違いで偽の失敗を出さない)
  test.skip(!process.env.LOOK_SNAPSHOT, '写真は npm run e2e:look(Playwright のコンテナ)で比べる')
  await page.route('**/api/home?*', (route) => route.fulfill({ json: LOOK }))
  await page.clock.setFixedTime(new Date('2026-12-03T10:00:00+09:00'))
  await page.goto('/')
  await expect(todoCard(page).locator('.ttext').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(page).toHaveScreenshot('home-402.png', { fullPage: true, animations: 'disabled', maxDiffPixelRatio: 0.002 })
})

test('ToDo の詳細: 小窓の一番下の欄に入れると、行の題の下に 1 行で出て、直す小窓に残る。空にすると消える', async ({ page }, info) => {
  const title = `E2E 詳細 ${info.project.name} ${Date.now()}`
  await page.goto('/')
  const card = todoCard(page)
  await card.getByRole('button', { name: 'ToDo を追加' }).click()
  const sheet = page.getByRole('dialog', { name: 'ToDo を追加する' })
  await sheet.getByLabel('やること').fill(title)
  await sheet.getByLabel('詳細(なくてもよい)').fill('無印の 2 合用')
  await sheet.getByRole('button', { name: '保存', exact: true }).click()
  await expect(sheet).toBeHidden()
  const row = card.locator('.dashlist li').filter({ hasText: title })
  await expect(row.locator('.tmemo')).toHaveText('無印の 2 合用')
  await row.getByRole('button', { name: `${title}を直す` }).click()
  const edit = page.getByRole('dialog', { name: 'ToDo を直す' })
  await expect(edit.getByLabel('詳細(なくてもよい)')).toHaveValue('無印の 2 合用')
  await edit.getByLabel('詳細(なくてもよい)').fill('')
  await edit.getByRole('button', { name: '保存', exact: true }).click()
  await expect(edit).toBeHidden()
  await expect(row.locator('.tmemo')).toHaveCount(0)
  // 後始末
  await row.getByRole('button', { name: `${title}を直す` }).click()
  await page.getByRole('dialog', { name: 'ToDo を直す' }).getByRole('button', { name: 'この ToDo を消す' }).click()
  const confirm = page.getByRole('alertdialog')
  if (await confirm.count()) await confirm.getByRole('button', { name: '消す' }).click()
  await expect(card.locator('.dashlist li').filter({ hasText: title })).toHaveCount(0)
})
