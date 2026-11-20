// 直す小窓の中身(基盤 表 E)
import { describe, expect, it } from 'vitest'
import { editView, fetchedOf, settle } from './editView'

const items = [{ id: 1, name: '洗剤' }]
const opened = (o: number | 'new' | null, started: { id: number; name: string } | null = null) => ({ opened: o, started })

describe('表 E 直す小窓の中身', () => {
  it.each(['waiting', 'failed', 'fresh'] as const)('E1 足すは、開いた後の取得によらず空の入力(%s)', (f) => {
    expect(editView(opened('new'), items, f)).toEqual({ kind: 'new' })
  })
  it('E2 直すで、入力の前に開いた後の取得がまだなら「読み込み中…」(端末に残した値から始めない)', () => {
    expect(editView(opened(1), items, 'waiting')).toEqual({ kind: 'waiting' })
  })
  it('E3 直すで、入力の前に開いた後の取得が失敗したら読み込めない(前に届いた応答があっても直させない)', () => {
    expect(editView(opened(1), items, 'failed')).toEqual({ kind: 'failed' })
  })
  it('E4 直すで、入力の前に届いた応答に相手があれば、その値から入力を作る', () => {
    expect(editView(opened(1), [{ id: 1, name: '新しい名前' }], 'fresh')).toEqual({ kind: 'edit', item: { id: 1, name: '新しい名前' } })
  })
  it('E5 直すで、入力の前に届いた応答に相手が無ければ閉じる', () => {
    expect(editView(opened(2), items, 'fresh')).toEqual({ kind: 'closed' })
  })
  it.each([
    ['waiting', items],
    ['failed', items],
    ['fresh', [{ id: 1, name: '家族が直した名前' }]],
    ['fresh', []],
  ] as const)('E6 入力を出した後は、取り直し(%s)によらず覚えた値のまま', (f, now) => {
    expect(editView(opened(1, { id: 1, name: '洗剤' }), now, f)).toEqual({ kind: 'edit', item: { id: 1, name: '洗剤' } })
  })
  it('E4 → E6 入力を出した時の相手を覚え、覚えた後と入力の前は state を変えない', () => {
    const s = opened(1)
    expect(settle(s, { kind: 'edit', item: { id: 1, name: '洗剤' } })).toEqual({ opened: 1, started: { id: 1, name: '洗剤' } })
    const started = opened(1, { id: 1, name: '洗剤' })
    expect(settle(started, { kind: 'edit', item: { id: 1, name: '洗剤' } })).toBe(started)
    expect(settle(s, { kind: 'waiting' })).toBe(s)
    const added = opened('new')
    expect(settle(added, { kind: 'new' })).toBe(added)
  })
  it('E5 相手が無くて閉じたら、閉じた state に戻す(後で同じ id が来ても勝手に開かない)', () => {
    expect(settle(opened(2), { kind: 'closed' })).toEqual(opened(null))
    const closed = opened(null)
    expect(settle(closed, { kind: 'closed' })).toBe(closed)
  })
  it('閉じている小窓は閉じたまま', () => {
    expect(editView(opened(null), items, 'fresh')).toEqual({ kind: 'closed' })
  })
  it('開いた後の取得: 失敗を先に見て、次に開いた後に届いたか', () => {
    expect(fetchedOf({ isError: false, isFetchedAfterMount: false })).toBe('waiting')
    expect(fetchedOf({ isError: false, isFetchedAfterMount: true })).toBe('fresh')
    expect(fetchedOf({ isError: true, isFetchedAfterMount: false })).toBe('failed')
    expect(fetchedOf({ isError: true, isFetchedAfterMount: true })).toBe('failed')
  })
})
