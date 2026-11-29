// 同じアプリの窓が 2 つあるとき、片方の窓の書き込みがもう片方の窓が足した写真を消さない(データと照合 §2.1)。
// 窓ごとの手元の並びはモジュールごとに持つので、モジュールを 2 回読み込んで 2 つの窓にし、端末の置き場(IndexedDB)は 1 つを共有する
import { expect, it, vi } from 'vitest'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }
let stored: Stored[] | undefined
vi.mock('idb-keyval', () => ({
  get: async () => stored,
  // 読み直しと書き込みが 1 つの取引(IndexedDB の readwrite)
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    stored = fn(stored)
  },
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }))
vi.mock('./query', () => ({
  api: { registerDraftSaver: () => undefined, request: vi.fn(), authState: () => 'ok', onAuthState: () => () => undefined },
  refetchAfterSave: vi.fn(async () => undefined),
}))

async function openWindow() {
  vi.resetModules()
  const w = await import('./trayStore')
  await w.idle()
  w.startSender(new EventTarget(), Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState }))
  await w.idle()
  return w
}
const file = () => new File([new Uint8Array([1])], 'x.jpg')
const ids = (w: Awaited<ReturnType<typeof openWindow>>) => w.trayState().photos.map((p) => p.id)

it('2 つの窓がそれぞれ写真を足しても、端末には両方が残る。後に書いた窓は前の窓の写真も見る', async () => {
  const a = await openWindow()
  const b = await openWindow()
  await a.addPhotos([file()])
  await b.addPhotos([file()])
  const [pa] = ids(a)
  const pb = ids(b).at(-1)
  expect(stored!.map((p) => p.id)).toEqual([pa, pb])
  expect(ids(b)).toEqual([pa, pb])
})

it('古い並びを見ている窓が写真を消しても、ほかの窓が足した写真は消えない', async () => {
  stored = undefined
  const a = await openWindow()
  const b = await openWindow()
  await a.addPhotos([file()])
  const [pa] = ids(a)
  await b.addPhotos([file()]) // a の窓はまだ b の写真を見ていない
  const [, pb] = ids(b)
  await a.removePhoto(pa!)
  expect(stored!.map((p) => p.id)).toEqual([pb])
  expect(ids(a)).toEqual([pb])
})
