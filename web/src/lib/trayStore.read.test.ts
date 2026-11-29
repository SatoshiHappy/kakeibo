// まだ一度も読めていない間の端末の読み込み(データと照合の表 DW の DW3・DW4)。モジュールを読んだ時から読めない端末を作るため、別のファイルにする
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean }
// 前に開いた時の送信待ちのレシートが 1 枚残っている端末
let stored: Stored[] | undefined = [{ id: 'old', jpeg: new Uint8Array([9]).buffer, cont: false, queued: true }]
let failReads = true
vi.mock('idb-keyval', () => ({
  get: async () => {
    if (failReads) throw new Error('idb_unavailable')
    return stored
  },
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    if (failReads) throw new Error('idb_unavailable') // 読めない端末は、読んでから書く取引も通らない
    stored = fn(stored)
  },
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }))
const request = vi.fn(async (key: string) => (key === 'POST /api/receipts' ? { id: 1 } : undefined))
vi.mock('./query', () => ({ api: { registerDraftSaver: () => undefined, request: (k: string) => request(k), authState: () => 'ok', onAuthState: () => () => undefined }, refetchAfterSave: vi.fn(async () => undefined) }))

const store = await import('./trayStore')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
})

it('DW4 一度も読めない間は並びを出さずに知らせ、足した写真は手元に持つ・DW3 読み直して読めたら、端末の並びに足した写真を重ねて出し、知らせを消し、残っていた送信待ちを送る', async () => {
  store.startSender(new EventTarget(), Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState }))
  await store.idle() // 開いた時の送る処理は読めずに終わる
  await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')]) // 投げない
  expect(store.trayState().loaded).toBe(false)
  expect(store.trayState().photos).toEqual([])
  expect(store.trayState().retrying).toBe(true)
  await vi.advanceTimersByTimeAsync(3000) // まだ読めない: 知らせのまま
  expect(store.trayState().retrying).toBe(true)
  failReads = false
  await vi.advanceTimersByTimeAsync(3000)
  expect(store.trayState().loaded).toBe(true)
  expect(store.trayState().retrying).toBe(false)
  await store.idle()
  // 残っていた送信待ち(old)を送り終え、足した写真は送る前の写真として残る
  expect(request.mock.calls.filter(([k]) => k === 'POST /api/receipts')).toHaveLength(1)
  expect(store.trayState().photos).toHaveLength(1)
  expect(store.trayState().photos[0]!.id).not.toBe('old')
  expect(stored?.map((p) => p.id)).toEqual([store.trayState().photos[0]!.id]) // 書き直しで、足した写真も端末に書けた
})
