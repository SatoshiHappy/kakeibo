// 振込のお祝いの文字の字体(styles.css の Mochiy Pop One の @font-face)が、お祝いの文字の字を全部含むか(データと照合 §4.15)。
// 字体は使う字の範囲だけを宣言するので、文字を変えて範囲を直し忘れると、その字だけ別の字体で出る
import { expect, it } from 'vitest'
import css from '../styles.css?raw'
import { CELEBRATION_TEXT } from './Celebration'

/** パッケージにある字体のファイルの名前 */
const files = new Set(Object.keys(import.meta.glob('../../node_modules/@fontsource/mochiy-pop-one/files/*.woff2')).map((k) => k.split('/').at(-1)))
const faces = [...css.matchAll(/@font-face \{ font-family: 'Mochiy Pop One';[^}]*\}/g)].map((m) => m[0])

it('お祝いの文字の字は、どれも宣言した字体の範囲に入り、字体のファイルがある', () => {
  expect(faces.length).toBeGreaterThan(0)
  const covered = new Set<number>()
  for (const face of faces) {
    const file = face.match(/url\('@fontsource\/mochiy-pop-one\/files\/([^']+)'\)/)?.[1]
    expect(file, face).toBeDefined()
    expect(files.has(file), file).toBe(true)
    for (const cp of face.match(/U\+[0-9A-F]+/gi) ?? []) covered.add(parseInt(cp.slice(2), 16))
  }
  const missing = [...new Set(CELEBRATION_TEXT)].filter((ch) => !covered.has(ch.codePointAt(0) ?? -1))
  expect(missing).toEqual([])
})
