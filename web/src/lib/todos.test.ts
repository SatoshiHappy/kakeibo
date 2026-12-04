// 家族の ToDo の画面の規則(見た目.md 表 TO・表 TF・表 TP)
import { describe, expect, it } from 'vitest'
import { compareTodos, dayLabel, emptyText, filterAfterSave, isOverdue, notifyAtOf, notifyText, todoPages, todoView, type Todo } from './todos'

let seq = 0
const todo = (o: Partial<Todo> = {}): Todo => ({
  id: ++seq,
  title: `t${seq}`,
  category: 'shop',
  dueOn: null,
  priority: false,
  memo: null,
  createdAt: '2026-12-01T00:00:00Z',
  doneAt: null,
  notify: null,
  ...o,
})
const ids = (xs: Todo[]) => xs.map((x) => x.id)

describe('表 TO の並び', () => {
  it('TO の 1 行: 優先の印があるものが先(期限より強い)', () => {
    const late = todo({ priority: true, dueOn: '2026-12-31' })
    const early = todo({ dueOn: '2026-12-02' })
    expect(ids([early, late].sort(compareTodos))).toEqual([late.id, early.id])
  })
  it('TO の 2 行: 期限の早いものが先・期限の無いものは後', () => {
    const none = todo()
    const b = todo({ dueOn: '2026-12-15' })
    const a = todo({ dueOn: '2026-12-02' })
    expect(ids([none, b, a].sort(compareTodos))).toEqual([a.id, b.id, none.id])
  })
  it('TO の 3 行: 期限が同じ(無しどうしも)なら早く足したものが先', () => {
    const later = todo({ createdAt: '2026-12-02T00:00:00Z' })
    const earlier = todo({ createdAt: '2026-12-01T00:00:00Z' })
    expect(ids([later, earlier].sort(compareTodos))).toEqual([earlier.id, later.id])
  })
  it('TO の 4 行: 同じ時刻に足したら番号の小さいもの', () => {
    const a = todo()
    const b = todo()
    expect(ids([b, a].sort(compareTodos))).toEqual([a.id, b.id])
  })
})

describe('表 TF の出す所', () => {
  const shopOpen = todo({ category: 'shop' })
  const shopDone = todo({ category: 'shop', doneAt: '2026-12-03T01:00:00Z' })
  const paperOpen = todo({ category: 'paper' })
  const paperDone = todo({ category: 'paper', doneAt: '2026-12-03T02:00:00Z' })
  const all = [shopOpen, shopDone, paperOpen, paperDone]
  it('TF1 絞り込みなし・まだ → まだの一覧', () => expect(ids(todoView(all, null).open)).toEqual([shopOpen.id, paperOpen.id]))
  it('TF2 絞り込みなし・完了から 24 時間未満 → 完了の欄(完了の新しい順)', () => expect(ids(todoView(all, null).done)).toEqual([paperDone.id, shopDone.id]))
  it('TF4 絞り込み c・カテゴリ c・まだ → まだの一覧', () => expect(ids(todoView(all, 'shop').open)).toEqual([shopOpen.id]))
  it('TF5 絞り込み c・カテゴリ c・完了 → 完了の欄', () => expect(ids(todoView(all, 'shop').done)).toEqual([shopDone.id]))
  it('TF6 絞り込み c・カテゴリ c 以外 → 出さない(まだも完了も)', () => {
    const v = todoView(all, 'chore')
    expect([...v.open, ...v.done]).toEqual([])
    expect(ids(todoView(all, 'paper').open)).not.toContain(shopOpen.id)
    expect(ids(todoView(all, 'paper').done)).not.toContain(shopDone.id)
  })
})

describe('表 TG 保存した後の絞り込み', () => {
  it('TG1 絞り込みなし → なしのまま', () => expect(filterAfterSave(null, 'chore')).toBeNull())
  it('TG2 絞り込み c・保存したカテゴリ c → c のまま', () => expect(filterAfterSave('shop', 'shop')).toBe('shop'))
  it('TG3 絞り込み c・保存したカテゴリ c 以外 → 外す', () => expect(filterAfterSave('shop', 'other')).toBeNull())
})

describe('表 TP の見せ方', () => {
  const n = (k: number) => Array.from({ length: k }, () => todo())
  it('TP1 0 件 = 空。文は絞り込みでカテゴリの名前', () => {
    expect(todoPages([])).toEqual({ kind: 'empty' })
    expect(emptyText(null)).toBe('やることはありません')
    expect(emptyText('out')).toBe('おでかけの ToDo はありません')
  })
  it('TP2 1 件と 5 件は縦に並べる', () => {
    expect(todoPages(n(1))).toMatchObject({ kind: 'list' })
    expect(todoPages(n(5))).toMatchObject({ kind: 'list' })
  })
  it('TP3 6 件は 5 件と 1 件の 2 ページ・11 件は 3 ページ', () => {
    const six = todoPages(n(6))
    expect(six.kind === 'pages' && six.pages.map((p) => p.length)).toEqual([5, 1])
    const eleven = todoPages(n(11))
    expect(eleven.kind === 'pages' && eleven.pages.map((p) => p.length)).toEqual([5, 5, 1])
  })
})

describe('文言と日時', () => {
  const members = [
    { id: 1, name: '夫', isMe: false, canNotify: true },
    { id: 2, name: '妻', isMe: true, canNotify: false },
  ]
  it('期限は曜日つき・今日はまだ過ぎていない', () => {
    expect(dayLabel('2026-12-15')).toBe('12/15(火)')
    expect(isOverdue('2026-12-02', '2026-12-03')).toBe(true)
    expect(isOverdue('2026-12-03', '2026-12-03')).toBe(false)
  })
  it('通知の行: 送った・まだ(日本時間)。宛先は家族の順', () => {
    expect(notifyText({ to: [1], at: '2026-12-03T01:00:00Z', sent: true }, members)).toBe('夫に送りました')
    expect(notifyText({ to: [2, 1], at: '2026-12-13T11:00:00Z', sent: false }, members)).toBe('夫・妻に12/13(日) 20:00')
  })
  it('日時の入力は日本時間として口の時刻にする。読めなければ null', () => {
    expect(notifyAtOf('2026-12-13T20:00')).toBe('2026-12-13T11:00:00Z')
    expect(notifyAtOf('')).toBeNull()
    expect(notifyAtOf('2026-12-13')).toBeNull()
  })
})
