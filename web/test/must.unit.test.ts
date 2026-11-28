// 型で表せない不変条件の確かめ(shared/must.ts)
import { describe, expect, it } from 'vitest'
import { must } from '../shared/must'

describe('must', () => {
  it('値があればそのまま返す(0・空の文字・false も値)', () => {
    expect(must(0, 'r')).toBe(0)
    expect(must('', 'r')).toBe('')
    expect(must(false, 'r')).toBe(false)
  })
  it('undefined・null なら理由の文を付けて投げる', () => {
    expect(() => must(undefined, '月の数だけ作った')).toThrow('invariant: 月の数だけ作った')
    expect(() => must(null, 'COUNT は 1 行を返す')).toThrow('invariant: COUNT は 1 行を返す')
  })
})
