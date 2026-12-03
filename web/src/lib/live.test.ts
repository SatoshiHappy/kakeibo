// 知らせの WebSocket のつなぎ直しの間(src/lib/live.ts の retryWaits。設計 データと照合 §4.18)
import { describe, expect, it } from 'vitest'
import { retryWaits } from './live'

describe('つなぎ直しの間', () => {
  it('つながらずに切れたら今の間を使い、倍にする(上限 30 秒で止めずに続ける)', () => {
    expect(retryWaits(1000, null, 0)).toEqual({ now: 1000, next: 2000 })
    expect(retryWaits(16_000, null, 0)).toEqual({ now: 16_000, next: 30_000 })
    expect(retryWaits(30_000, null, 0)).toEqual({ now: 30_000, next: 30_000 })
  })
  it('10 秒より長くつながっていたら 1 秒に戻す。10 秒ちょうどまでは戻さない(受けてすぐ閉じられ続けるときは延ばす)', () => {
    expect(retryWaits(8000, 0, 9_999)).toEqual({ now: 8000, next: 16_000 })
    expect(retryWaits(8000, 0, 10_000)).toEqual({ now: 8000, next: 16_000 })
    expect(retryWaits(8000, 0, 10_001)).toEqual({ now: 1000, next: 2000 })
  })
})
