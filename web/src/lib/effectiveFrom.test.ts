import { describe, expect, it } from 'vitest'
import { fromMonthText } from './effectiveFrom'

describe('予算・負担額の画面の「どの月から」(§4.11・§4.16)', () => {
  it('行が無ければまだ入れていない・この月の行ならこの月から・前の月の行ならその月から', () => {
    expect(fromMonthText(null, '2026-11')).toBe('まだ入れていない')
    expect(fromMonthText('2026-11', '2026-11')).toBe('この月から')
    expect(fromMonthText('2026-10', '2026-11')).toBe('2026年10月から')
  })
})
