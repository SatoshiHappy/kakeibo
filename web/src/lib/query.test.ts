// 端末に残した応答を、開いた時に先に出す(基盤 §2.3)
import { dehydrate, QueryClient, type Query } from '@tanstack/react-query'
import { persistQueryClientRestore, type PersistedClient } from '@tanstack/react-query-persist-client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { CACHE_VERSION, PERSIST_MAX_AGE, persistable, queryDefaults } = await import('./query')

afterEach(() => {
  vi.useRealTimers()
})

it('戻した応答は、見ている画面が無くても残る(gcTime がタイマーの上限を超えてすぐ捨てられない)', async () => {
  vi.useFakeTimers() // 偽のタイマーも上限(2^31−1 ms)を超えた待ちをすぐ発火させる(本物と同じ)
  const saved = new QueryClient()
  saved.setQueryData(['/api/home?month=2026-11'], { month: '2026-11' })
  const client: PersistedClient = { buster: CACHE_VERSION, timestamp: Date.now(), clientState: dehydrate(saved) }
  const persister = { persistClient: async () => undefined, restoreClient: async () => client, removeClient: async () => undefined }
  const queryClient = new QueryClient({ defaultOptions: queryDefaults })

  await persistQueryClientRestore({ queryClient, persister, maxAge: PERSIST_MAX_AGE, buster: CACHE_VERSION })
  vi.advanceTimersByTime(60 * 60 * 1000)

  expect(queryClient.getQueryData(['/api/home?month=2026-11'])).toEqual({ month: '2026-11' })
})

describe('端末に残す応答(persistable)', () => {
  const now = Date.UTC(2026, 10, 20)
  const query = (status: 'success' | 'error' | 'pending', dataUpdatedAt: number) => ({ state: { status, dataUpdatedAt } }) as unknown as Query
  it('取ってから 30 日ちょうどまでは残し、それを過ぎたら残さない', () => {
    expect(persistable(query('success', now - PERSIST_MAX_AGE + 1), now)).toBe(true)
    expect(persistable(query('success', now - PERSIST_MAX_AGE), now)).toBe(true)
    expect(persistable(query('success', now - PERSIST_MAX_AGE - 1), now)).toBe(false)
  })
  it('取るのに成功していない応答は残さない', () => {
    expect(persistable(query('error', now), now)).toBe(false)
    expect(persistable(query('pending', now), now)).toBe(false)
  })
})
