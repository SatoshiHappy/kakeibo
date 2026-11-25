import { describe, expect, it } from 'vitest'
import { errorName } from './errorName'

describe('errorName', () => {
  it('Error は名前と文の初めの 80 字', () => {
    expect(errorName(new TypeError('x'.repeat(100)))).toBe(`TypeError ${'x'.repeat(80)}`)
  })
  it('Error でない値は文字にして初めの 80 字', () => {
    expect(errorName('y'.repeat(100))).toBe('y'.repeat(80))
    expect(errorName(404)).toBe('404')
  })
})
