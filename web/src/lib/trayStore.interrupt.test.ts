// 写真を何枚か縮めている途中に、ほかの変更が並びを配っても、縮め終えた写真の中身を失わない(データと照合 §2.1)。
// 割り込みの経路: 送る前の読み直し・送り終わりの並びの変更・同時に走るもう 1 つの「足す」
import { beforeEach, expect, it, vi } from 'vitest'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }
let stored: Stored[] | undefined
vi.mock('idb-keyval', () => ({
  get: async () => stored,
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    stored = fn(stored)
  },
}))
// 縮めるのは呼んだ順に手で終わらせる
const shrinking: ((b: Blob) => void)[] = []
vi.mock('./photo', () => ({ shrinkToJpeg: () => new Promise<Blob>((r) => shrinking.push(r)) }))
const request = vi.fn()
vi.mock('./query', () => ({
  api: { registerDraftSaver: () => undefined, request: (...a: unknown[]) => request(...a), authState: () => 'ok' },
  refetchAfterSave: vi.fn(async () => undefined),
}))

const store = await import('./trayStore')
const file = () => new File([new Uint8Array([1])], 'x.jpg')
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' })
const tick = () => new Promise((r) => setTimeout(r, 0))
/** n 個目に呼ばれた縮めるを終わらせる */
async function finishShrink(n: number) {
  await vi.waitFor(() => expect(shrinking.length).toBeGreaterThanOrEqual(n))
  shrinking[n - 1]!(jpeg())
  await tick()
}
/** 並びの全部の写真が中身を持ち、端末にもバイト列で置かれた */
function allHaveData(count: number) {
  const photos = store.trayState().photos
  expect(photos).toHaveLength(count)
  for (const p of photos) expect(p.blob).toBeInstanceOf(Blob)
  expect(stored).toHaveLength(count)
  for (const p of stored!) expect(p.jpeg).toBeInstanceOf(ArrayBuffer)
}

beforeEach(async () => {
  for (const p of store.trayState().photos) await store.removePhoto(p.id)
  shrinking.length = 0
  request.mockReset()
})

it('縮めている途中に送る前の読み直しが並びを配っても、縮め終えた写真の中身は残る', async () => {
  const adding = store.addPhotos([file(), file()])
  await finishShrink(1)
  await store.resumeSending() // 送信待ちが無くても、送る前に端末の並びを読み直して配る
  await finishShrink(2)
  await adding
  allHaveData(2)
})

it('縮めている途中に送り終わった写真が並びから外れても、縮め終えた写真の中身は残る', async () => {
  const queued = store.addPhotos([file()])
  await finishShrink(1)
  await queued
  let release!: () => void
  request.mockImplementation(async (key: string) => {
    if (key === 'POST /api/receipts/:id/read') return undefined
    await new Promise<void>((r) => (release = r))
    return { id: 1 }
  })
  await store.sendTray()
  const adding = store.addPhotos([file(), file()])
  await finishShrink(2)
  release() // 送り終わり: 送れた写真を並びから外す変更が並びを配る
  await store.idle()
  await finishShrink(3)
  await adding
  allHaveData(2)
})

it('縮めている途中にもう 1 つの「足す」が先に終わっても、両方の写真の中身が残る', async () => {
  const first = store.addPhotos([file(), file()])
  await finishShrink(1) // 1 つ目の「足す」の 1 枚目。2 枚目(2 個目の縮める)を縮めている途中
  const second = store.addPhotos([file()])
  await finishShrink(3) // 2 つ目の「足す」の 1 枚(先に並びに入って配る)
  await second
  await finishShrink(2)
  await first
  allHaveData(3)
})
