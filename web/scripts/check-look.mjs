// 見た目のずれの検査(docs/仕様/見た目.md §7。承認したモックが正で、ずれた画面は不正): 機械で止められるものを npm test の前に落とす。
// 1. 色の直書き: src/styles.css の最初の :root(トークンの置き場)の外と、画面の部品(src/**/*.tsx)に #… ・rgb( ・hsl( を書かない(トークンの名前だけを使う)
// 2. 承認した画面(ホーム。styles.css の「===== ホーム」から「下のタブ: 今いるタブ」の前まで)の字の大きさは §3 の段だけ・角は §5 の値だけ
// 3. 波(var(--wave))を当てる規則は 1 つだけ(1 画面に 1 つ = §4 の 1)
// 押す所の 44px・ボタンの種類・写真の比べは E2E(e2e/home.spec.ts の「ずれの検知」)。
// 走らせ方: `node scripts/check-look.mjs`(npm test の最初の方で走る)。最初に見本(落ちる例・通る例)で検査が効くことを確かめる
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
/** 見た目.md §3 の字の段(px) */
const FONT_SIZES = new Set(['28px', '23px', '16px', '15px', '14px', '12px', '11px', '10px'])
/** 見た目.md §5 の角(面 20・ボタンと入力欄 16・選ぶ札 14・シートの上 28・丸) */
const RADII = new Set(['20px', '16px', '14px', '28px 28px 0 0', 'var(--r-pill)'])
const HOME_START = '/* ===== ホーム'
const HOME_END = '/* 下のタブ: 今いるタブは'
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/

/** CSS の中の色の直書き(最初の :root の塊を除く)。見つけた行を返す */
export function colorLiterals(css) {
  const start = css.indexOf(':root {')
  let end = start
  if (start >= 0) {
    let depth = 0
    for (let i = css.indexOf('{', start); i < css.length; i++) {
      if (css[i] === '{') depth++
      else if (css[i] === '}' && --depth === 0) {
        end = i
        break
      }
    }
  }
  const outside = start >= 0 ? css.slice(0, start) + ' '.repeat(end - start + 1) + css.slice(end + 1) : css
  return outside
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')) // 注釈の中は数えない
    .split('\n')
    .filter((l) => COLOR.test(l))
}

/** 承認した画面の塊の字の大きさ・角の外れ */
export function offScale(block) {
  const out = []
  for (const m of block.matchAll(/font-size:\s*([^;}]+)/g)) if (!FONT_SIZES.has(m[1].trim())) out.push(`font-size: ${m[1].trim()}`)
  for (const m of block.matchAll(/border-radius:\s*([^;}]+)/g)) if (!RADII.has(m[1].trim())) out.push(`border-radius: ${m[1].trim()}`)
  return out
}

/** 波を当てる規則の数 */
export const waveRules = (css) => css.split('}').filter((r) => r.includes('var(--wave)')).length

function selfTest() {
  const bad = [
    colorLiterals(':root { --a: #fff; }\n.x { color: #202522; }').length === 1,
    colorLiterals(':root { --a: #fff; }\n.x { background: rgb(0 0 0 / .3); }').length === 1,
    colorLiterals(':root { --a: #fff; }\n/* #fff は注釈 */\n.x { color: var(--a); }').length === 0,
    offScale('.home .x { font-size: 13px; }').length === 1,
    offScale('.home .x { font-size: 14px; border-radius: 12px; }').length === 1,
    offScale('.home .x { font-size: 28px; border-radius: var(--r-pill); }').length === 0,
    waveRules('.a { mask: var(--wave); } .b { mask: var(--wave); }') === 2,
  ]
  const i = bad.indexOf(false)
  if (i >= 0) throw new Error(`見た目の検査の見本 ${i + 1} が期待どおりでない(検査が効いていない)`)
}

function tsxFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return tsxFiles(p)
    return e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [p] : []
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  selfTest()
  const css = readFileSync(join(root, 'src/styles.css'), 'utf8')
  const problems = []
  for (const l of colorLiterals(css)) problems.push(`src/styles.css の色の直書き: ${l.trim()}`)
  for (const f of tsxFiles(join(root, 'src'))) for (const l of readFileSync(f, 'utf8').split('\n')) if (COLOR.test(l) && !l.trim().startsWith('//')) problems.push(`${f.slice(root.length)} の色の直書き: ${l.trim()}`)
  const a = css.indexOf(HOME_START)
  const b = css.indexOf(HOME_END)
  if (a < 0 || b < a) problems.push('styles.css にホームの塊の印が無い(検査の範囲が分からない)')
  else for (const x of offScale(css.slice(a, b))) problems.push(`ホームの字・角が見た目.md の段の外: ${x}`)
  const waves = waveRules(css)
  if (waves > 1) problems.push(`波の規則が ${waves} つ(1 画面に 1 つ)`)
  if (problems.length > 0) {
    console.error(`見た目の検査で ${problems.length} 件:`)
    for (const p of problems) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log('見た目の検査: 見本 7 個のとおり・色の直書き 0・ホームの字と角は段のとおり・波は 1 つ')
}
