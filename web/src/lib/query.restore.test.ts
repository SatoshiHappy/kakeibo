// 端末の応答を戻すのを待つ上限(基盤 §2.3)。IndexedDB が答えない端末でも、画面を描くのを止めない
import { afterEach, expect, it, vi } from 'vitest'

const idb = vi.hoisted(() => ({ answer: false, sets: 0, stored: { buster: '6', timestamp: 1, clientState: { queries: [], mutations: [] } } }))
// answer = false のとき、IndexedDB が答えない(get・del が終わらない)端末を真似る
vi.mock('idb-keyval', () => ({
  get: () => (idb.answer ? Promise.resolve(idb.stored) : new Promise(() => undefined)),
  set: async () => void idb.sets++,
  del: () => (idb.answer ? Promise.resolve() : new Promise(() => undefined)),
}))
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { persister, RESTORE_TIMEOUT_MS } = await import('./query')

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  idb.answer = false
})

it('IndexedDB が答えれば、残した応答を戻し、その後の変化を端末に書く', async () => {
  idb.answer = true
  expect(await persister.restoreClient()).toBe(idb.stored)
  await persister.persistClient(idb.stored)
  expect(idb.sets).toBe(1)
})

it('IndexedDB が答えなければ、上限の時間ちょうどで戻さずに終える(その手前では待つ)', async () => {
  vi.useFakeTimers()
  let done = false
  const restored = persister.restoreClient().then((c) => {
    done = true
    return c
  })
  await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS - 1)
  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(done).toBe(true)
  expect(await restored).toBeUndefined()
  // 打ち切った後は、この開いている間は書かない(残した応答を網の分だけで上書きしない)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  idb.sets = 0
  await persister.persistClient(idb.stored)
  expect(idb.sets).toBe(0)
})

it('戻す途中の削除(期限切れ・版違い)も、IndexedDB が答えなければ上限の時間で終える', async () => {
  vi.useFakeTimers()
  let done = false
  void persister.removeClient().then(() => (done = true))
  await vi.advanceTimersByTimeAsync(RESTORE_TIMEOUT_MS - 1)
  expect(done).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(done).toBe(true)
})
