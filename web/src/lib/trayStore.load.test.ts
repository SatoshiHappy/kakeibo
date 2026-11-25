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
vi.mock('./query', () => ({ api: { registerDraftSaver: () => undefined, request }, refetchAfterSave: vi.fn() }))

const store = await import('./trayStore')

it('開いた時に並びを読めなければ、読み込み前のまま(送信待ちが無いと見せない)', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  store.startSender(new EventTarget(), Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState }))
  await store.idle()
  expect(store.trayState().loaded).toBe(false)
  expect(request).not.toHaveBeenCalled()
  expect(errors).toHaveBeenCalledWith('receipt_send_failed', expect.any(Error)) // 握りつぶさず記録する
})
