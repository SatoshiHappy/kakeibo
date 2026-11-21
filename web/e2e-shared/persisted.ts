// 画面が最後の応答を端末(IndexedDB の keyval-store の kakeibo-query = src/lib/query.ts)に残し終えるのを待つ(E2E の共通)
import type { Page } from '@playwright/test'

/** 残した応答に needle の字が入るまで待つ。表がまだ無いときは作らずに待ち直す(open が空の表を作ると、画面の後の読み書きが失敗するため) */
export async function waitPersisted(page: Page, needle: string) {
  await page.waitForFunction(
    (n) =>
      new Promise<boolean>((res) => {
        const open = indexedDB.open('keyval-store')
        open.onerror = () => res(false)
        open.onupgradeneeded = () => {
          // まだ無い = 画面が作る前。作らずにやめる
          open.transaction?.abort()
          res(false)
        }
        open.onsuccess = () => {
          const db = open.result
          if (!db.objectStoreNames.contains('keyval')) {
            db.close()
            return res(false)
          }
          const get = db.transaction('keyval').objectStore('keyval').get('kakeibo-query')
          get.onerror = () => {
            db.close()
            res(false)
          }
          get.onsuccess = () => {
            db.close()
            res(JSON.stringify(get.result ?? null).includes(n))
          }
        }
      }),
    needle,
  )
}
