// 端末の並びを読めないとき(WebKit の IndexedDB の失敗など)、空の並びを読めたものとして配らない(データと照合 §2.1)
import { expect, it, vi } from 'vitest'

vi.mock('idb-keyval', () => ({
  get: async () => {
    throw new Error('idb_unavailable')
  },
  update: async () => undefined,
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob() }))
const request = vi.fn()
vi.mock('./query', () => ({ api: { registerDraftSaver: () => undefined, request, onAuthState: () => () => undefined }, refetchAfterSave: vi.fn() }))

const store = await import('./trayStore')

it('DW4 開いた時・送る処理の初めに一度も読めなければ、読み込み前のまま(送信待ちが無いと見せない)・知らせを出す', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  store.startSender(new EventTarget(), Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState }))
  await store.idle()
  expect(store.trayState().loaded).toBe(false)
  expect(store.trayState().retrying).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect(errors).toHaveBeenCalledWith('tray_load_failed', expect.any(Error)) // 握りつぶさず記録する(1 回だけ)
})
