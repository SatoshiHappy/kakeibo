// 端末の並びの読み込みだけが失敗し、書き込み(読んでから書く取引)は通る端末(データと照合の表 DW の DW1・DW5)。モジュールを新しく読むため別のファイルにする
import { expect, it, vi } from 'vitest'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean }
let stored: Stored[] | undefined = [{ id: 'old', jpeg: new Uint8Array([9]).buffer, cont: false }]
let failGets = true
vi.mock('idb-keyval', () => ({
  get: async () => {
    if (failGets) throw new Error('idb_unavailable')
    return stored
  },
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    stored = fn(stored)
  },
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }))
const request = vi.fn(async () => undefined)
vi.mock('./query', () => ({ api: { registerDraftSaver: () => undefined, request: () => request(), authState: () => 'ok' }, refetchAfterSave: vi.fn(async () => undefined) }))

const store = await import('./trayStore')

it('DW1 まだ一度も読めていない間に書けたら、読めたのと同じに並びを出して知らせを消す・DW5 その後に読めなくても「送る」は投げずに手元の並びに送信待ちの印を付け、送る処理は送らずに止める', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
  // 書く取引の中で端末の並び(old)を読めたので、並びを出す
  expect(store.trayState().loaded).toBe(true)
  expect(store.trayState().photos.map((p) => p.id)).toContain('old')
  expect(store.trayState().photos).toHaveLength(2)
  expect(store.trayState().retrying).toBe(false)
  expect(store.trayState().retrying).toBe(store.isRetrying())
  await store.sendTray() // 読めなくても投げない
  await store.idle()
  expect(stored?.every((p) => p.queued)).toBe(true) // 手元の並びに送信待ちの印を付けて書けた
  expect(request).not.toHaveBeenCalled() // 送る処理の初めの読み直しで読めないので送らない
  expect(store.isStalled(store.trayState())).toBe(true)
})
