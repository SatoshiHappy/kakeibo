// 見た目のずれの検査(docs/仕様/見た目.md §7。承認したモックが正で、ずれた画面は不正): 機械で止められるものを npm test の前に落とす。
// 1. 色の直書き: src/styles.css の最初の :root(トークンの置き場)の外と、画面の部品(src/**/*.tsx)に #… ・rgb( ・hsl( を書かない(トークンの名前だけを使う)
// 2. 承認した画面(ホーム。styles.css の「===== ホーム」から「下のタブ: 今いるタブ」の前まで)の字の大きさは §3 の段だけ・角は §5 の値だけ
// 3. 波(var(--wave))を当てる規則は 1 つだけ(1 画面に 1 つ = §4 の 1)
// 4. 操作の決まり(見た目.md §5a。2026-12-03 利用者「知識不足で既存の慣習破ってる部分ないかな？」→「実装時にキャッチする」): 画面の字に決まりの外の言葉
//    (足す・捨てる・記録する・キャンセル)を使わない・見出し(h2)の中に字のボタンと「＋ 追加」を置かない・「＋」の字のボタンは AddButton だけ・字を入れる欄は選んだときの線が 1 本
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

// 注釈(行の注釈・塊の注釈・JSX の注釈)を消した tsx(画面に出る字と書き方だけを見る)
export const withoutComments = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,)}\]])\/\/.*$/gm, '$1')
/** 決まりの外の言葉(見た目.md §5a: 追加 =「＋ 追加」・決定 =「保存」・消す =「〜を消す」・やめる =「やめる」) */
const OFF_WORDS = /足す|捨てる|記録する|キャンセル/
export const offWords = (src) => withoutComments(src).split('\n').filter((l) => OFF_WORDS.test(l))
/** 見出し(h2)の中の字のボタン・「＋ 追加」 */
export const headingButtons = (src) => [...withoutComments(src).matchAll(/<h2[\s>][\s\S]*?<\/h2>/g)].map((m) => m[0]).filter((h) => /className="textbtn|<AddButton/.test(h))
/** AddButton の外の「＋」「+」で始まる字のボタン */
export const plusButtons = (src) => withoutComments(src).split('\n').filter((l) => /(>|^)\s*[＋+]\s?\S/.test(l) && !/[=<>]\s*[＋+]\s*\d|\+\s*\(|\+\s*[a-z{]/.test(l))
/** 字を入れる欄の選んだときの線が 1 本か(外の線を消す規則がある) */
export const singleFocusLine = (css) => /input:not\(\[type="checkbox"\], \[type="radio"\]\):focus-visible, select:focus-visible, textarea:focus-visible \{ outline: none; \}/.test(css)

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
    offWords("<button>足す</button>").length === 1,
    offWords("// 足す は注釈\n<button>保存</button>").length === 0,
    offWords("{/* 捨てる */}\n<span>消す</span>").length === 0,
    offWords("<p>{'a//b'} 足す</p>").length === 1,
    offWords("const u = 'https://x' // 足す").length === 0,
    offWords("<button>保存</button>{x}// 足す").length === 0,
    headingButtons('<h2 id="x">\n<span>商品</span>\n<button className="textbtn">+ 足す</button>\n</h2>').length === 1,
    headingButtons('<h2>\n<span>商品</span>\n</h2>\n<button className="textbtn">x</button>').length === 0,
    plusButtons('          + 足す').length === 1,
    plusButtons('const a = b + 1').length === 0,
    singleFocusLine('input:not([type="checkbox"], [type="radio"]):focus-visible, select:focus-visible, textarea:focus-visible { outline: none; }'),
    !singleFocusLine(':focus-visible { outline: 2px solid red; }'),
  ]
  const i = bad.indexOf(false)
  if (i >= 0) throw new Error(`見た目の検査の見本 ${i + 1} が期待どおりでない(検査が効いていない)`)
  return bad.length
}

function tsxFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return tsxFiles(p)
    return e.name.endsWith('.tsx') && !e.name.includes('.test.') ? [p] : []
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const samples = selfTest()
  const css = readFileSync(join(root, 'src/styles.css'), 'utf8')
  const problems = []
  for (const l of colorLiterals(css)) problems.push(`src/styles.css の色の直書き: ${l.trim()}`)
  for (const f of tsxFiles(join(root, 'src'))) for (const l of readFileSync(f, 'utf8').split('\n')) if (COLOR.test(l) && !l.trim().startsWith('//')) problems.push(`${f.slice(root.length)} の色の直書き: ${l.trim()}`)
  const a = css.indexOf(HOME_START)
  const b = css.indexOf(HOME_END)
  if (a < 0 || b < a) problems.push('styles.css にホームの塊の印が無い(検査の範囲が分からない)')
  else for (const x of offScale(css.slice(a, b))) problems.push(`ホームの字・角が見た目.md の段の外: ${x}`)
  for (const f of tsxFiles(join(root, 'src'))) {
    const src = readFileSync(f, 'utf8')
    const name = f.slice(root.length)
    for (const l of offWords(src)) problems.push(`${name} に決まりの外の言葉(足す・捨てる・記録する・キャンセル。見た目.md §5a): ${l.trim()}`)
    for (const h of headingButtons(src)) problems.push(`${name} の見出しの中にボタン(足す・直すは箱の下の帯へ。見た目.md §5a): ${h.replace(/\s+/g, ' ').slice(0, 80)}`)
    if (!name.endsWith('AddButton.tsx')) for (const l of plusButtons(src)) problems.push(`${name} に AddButton の外の「＋」のボタン(見た目.md §5a): ${l.trim()}`)
  }
  if (!singleFocusLine(css)) problems.push('styles.css に字を入れる欄の外の線を消す規則が無い(選んだときの線は縁の緑 1 本 = 見た目.md §5a)')
  const waves = waveRules(css)
  if (waves > 1) problems.push(`波の規則が ${waves} つ(1 画面に 1 つ)`)
  if (problems.length > 0) {
    console.error(`見た目の検査で ${problems.length} 件:`)
    for (const p of problems) console.error(`  ${p}`)
    process.exit(1)
  }
  console.log(`見た目の検査: 見本 ${samples} 個のとおり・色の直書き 0・ホームの字と角は段のとおり・波は 1 つ・操作の決まりの外 0`)
}
