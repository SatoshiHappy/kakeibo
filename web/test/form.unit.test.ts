// 契約の欄から FormData を作る(shared/form.ts。画面と MCP のツールが使う)
import { describe, expect, it } from 'vitest'
import { formBody } from '../shared/form'

describe('formBody', () => {
  it('文字・ファイルは 1 つずつ入れ、ファイルの並びは同じ名前で順に足す', () => {
    const a = new File(['a'], '1.jpg', { type: 'image/jpeg' })
    const b = new File(['b'], '2.jpg', { type: 'image/jpeg' })
    const form = formBody('POST /api/receipts', { clientRequestId: 'r1', images: [a, b] })
    expect(form.get('clientRequestId')).toBe('r1')
    expect(form.getAll('images').map((f) => (f as File).name)).toEqual(['1.jpg', '2.jpg'])
    expect([...form.keys()]).toEqual(['clientRequestId', 'images', 'images'])
  })
  it('省ける欄は、渡さなければ入れず、渡せば入れる', () => {
    const file = new File(['x'], 'a.csv', { type: 'text/csv' })
    expect([...formBody('POST /api/statements', { file }).keys()]).toEqual(['file'])
    const full = formBody('POST /api/statements', { file, expectedRows: '2', expectedTotal: '2000' })
    expect([full.get('expectedRows'), full.get('expectedTotal')]).toEqual(['2', '2000'])
  })
})
