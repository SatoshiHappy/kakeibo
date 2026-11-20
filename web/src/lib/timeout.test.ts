// 端末の置き場を待つ上限
import { afterEach, expect, it, vi } from 'vitest'
import { withTimeout } from './timeout'

afterEach(() => {
  vi.useRealTimers()
})

it('上限の手前までは待ち、上限ちょうどで fallback を返す', async () => {
  vi.useFakeTimers()
  let result: string | undefined
  void withTimeout(new Promise<string>(() => undefined), 100, 'fallback').then((r) => (result = r))
  await vi.advanceTimersByTimeAsync(99)
  expect(result).toBeUndefined()
  await vi.advanceTimersByTimeAsync(1)
  expect(result).toBe('fallback')
})

it('上限より先に終われば、その結果を返してタイマーを片付ける', async () => {
  vi.useFakeTimers()
  expect(await withTimeout(Promise.resolve('stored'), 100, 'fallback')).toBe('stored')
  expect(vi.getTimerCount()).toBe(0)
})

it('上限より先に失敗すれば、その誤りを返す(握りつぶさない)', async () => {
  vi.useFakeTimers()
  await expect(withTimeout(Promise.reject(new Error('idb')), 100, 'fallback')).rejects.toThrow('idb')
  expect(vi.getTimerCount()).toBe(0)
})
