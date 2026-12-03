// 共通のシート(components/Sheet.tsx)を引く E2E の手(ホームの ToDo のシートと固定費入力のシートが使う)
import { expect, type Locator, type Page } from '@playwright/test'

export function sheetHand(page: Page, sheet: Locator) {
  const head = sheet.locator('.sheet-head')
  // シートの動き(開く・戻る)が終わってから位置を測る・押す
  const settle = () => sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined))
  // 離したのが画面に届いて(つかむのが外れて)から次へ進む(負荷が高いと届くのが遅れ、次の押しが離しとして扱われる)
  const released = () => expect.poll(async () => (await head.count()) > 0 && (await head.evaluate((el) => el.hasPointerCapture(1)))).toBe(false)
  /** つかむ所を dy だけ下へ引いて離す */
  const pull = async (dy: number) => {
    await settle()
    const box = await head.boundingBox()
    if (!box) throw new Error('つかむ所が無い')
    const x = box.x + box.width / 2
    const y = box.y + 8
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + dy, { steps: 6 })
    await page.mouse.up()
    await released()
  }
  return { head, settle, released, pull }
}
