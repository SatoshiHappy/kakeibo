// 振込のお祝い(データと照合 §4.15・表 CB。2026-12-02〜03 ユーザー指示・モック https://claude.ai/artifact/JVh7kHNwYDry2zLVX4acuR の第 10 版)。
// 「目指せ！けっこん貯金！！」をポップ体で叩きつけ(ババーン)、教会と 2 人の写真(LINE スタンプの王冠つきの版)を出し、ハートを飛ばす。
// 背景の光は真ん中だけで、縁はグラデーションで下の画面へ溶かす。画面の上に popover="manual" で重ね、真ん中を押すか LIFE_MS で閉じる。
// 動きを減らす設定の端末では、揺れ・光の点滅・ハート・キラキラを出さず、絵と文字だけを出す(styles.css の .celebrate)
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { pathOf } from '../lib/api'

export const CELEBRATION_TEXT = '目指せ！けっこん貯金！！'
/** 出している時間。CSS の全体の出入りの長さも、この値を --life で受ける */
const LIFE_MS = 3600
const PHOTO = pathOf('GET /api/celebration/photo', {})

const pick = <T,>(xs: readonly [T, ...T[]], i: number): T => xs[i % xs.length] ?? xs[0]
const HEART_COLORS = ['var(--party-roof)', 'var(--party-roof-dark)', 'var(--party-pink)', 'var(--party-orange)', 'var(--party-glass)'] as const
const ms = (n: number) => `${n}ms`

/** 下から昇るハート(位置・大きさ・遅れは番号から決める = 描くたびに変わらない) */
const FLOAT = Array.from({ length: 30 }, (_, i) => ({
  '--x': `${((i * 37.3) % 92) + 2}%`,
  '--size': `${16 + (i % 4) * 7}px`,
  '--sway': `${((i % 5) - 2) * 14}px`,
  '--dur': ms(2600 + (i % 4) * 250),
  '--delay': ms((i % 10) * 110),
  '--color': pick(HEART_COLORS, i),
}))
/** 2 人のところから 2 回はじけるハート(文字と写真を叩きつけた時) */
const BURST = [
  { n: 18, delay: 280 },
  { n: 14, delay: 520 },
].flatMap(({ n, delay }) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI
    const d = 130 + (i % 3) * 35
    return { '--dx': `${Math.round(Math.cos(a) * d)}px`, '--dy': `${Math.round(Math.sin(a) * d)}px`, '--delay': ms(delay), '--color': pick(HEART_COLORS, i) }
  }),
)
/** 玉ボケ(ゆっくりまたたく) */
const BOKEH = Array.from({ length: 16 }, (_, i) => ({
  '--x': `${((i * 41.7) % 96) - 4}%`,
  '--y': `${(i * 29.3) % 92}%`,
  '--size': `${24 + ((i * 23) % 60)}px`,
  '--rise': `${-10 - (i % 3) * 6}px`,
  '--dur': ms(1400 + (i % 5) * 300),
  '--delay': ms((i % 7) * 150),
}))
/** キラキラ(ふくらんで消える。1 秒に 3 回より速く点滅させない) */
const SPARK = Array.from({ length: 14 }, (_, i) => ({
  '--x': `${((i * 53.9) % 92) + 2}%`,
  '--y': `${((i * 37.1) % 88) + 4}%`,
  '--size': `${14 + (i % 4) * 8}px`,
  '--dur': ms(900 + (i % 3) * 200),
  '--delay': ms(200 + (i % 9) * 260),
}))

const vars = (v: Record<string, string>) => v as CSSProperties

/** 白い教会(鐘楼・十字・ハートのバラ窓・アーチの扉)。鐘が揺れる */
function Church() {
  return (
    <svg className="church" viewBox="0 0 200 240" stroke="var(--party-line)" strokeWidth="2" strokeLinejoin="round">
      <rect x="97" y="1" width="6" height="22" fill="var(--party-gold)" />
      <rect x="90" y="7" width="20" height="6" fill="var(--party-gold)" />
      <polygon points="76,54 100,20 124,54" fill="var(--party-roof)" />
      <rect x="82" y="54" width="36" height="62" fill="var(--party-wall)" />
      <path d="M90 94 V74 a10 10 0 0 1 20 0 V94 Z" fill="var(--party-shade)" />
      <g className="bell">
        <path d="M93 90 q0 -13 7 -13 q7 0 7 13 z" fill="var(--party-gold)" />
        <circle cx="100" cy="92" r="2.5" fill="var(--party-gold)" />
      </g>
      <polygon points="24,142 100,98 176,142" fill="var(--party-roof)" />
      <rect x="38" y="140" width="124" height="99" fill="var(--party-wall)" />
      <circle cx="100" cy="166" r="15" fill="var(--party-glass)" />
      <path d="M100 174 c-9 -6 -10 -13 -5 -15 c3 -1 5 1 5 3 c0 -2 2 -4 5 -3 c5 2 4 9 -5 15 z" fill="var(--party-roof-dark)" stroke="none" />
      <path d="M52 200 V184 a8 8 0 0 1 16 0 V200 Z" fill="var(--party-glass)" />
      <path d="M132 200 V184 a8 8 0 0 1 16 0 V200 Z" fill="var(--party-glass)" />
      <path d="M84 239 V212 a16 16 0 0 1 32 0 V239 Z" fill="var(--party-roof-dark)" />
    </svg>
  )
}

/** 2 行の文字(白い太フチとピンクの影の層の上に、金→ピンクのグラデの層を重ねる) */
const lines = (
  <>
    <span className="l1">目指せ！</span>
    <span className="l2">けっこん貯金！！</span>
  </>
)

/** count が増えるたびに 1 回お祝いを出す(0 は出さない。出すかは呼び手 = 表 CB) */
export function Celebration({ count }: { count: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  // 写真が無い(R2 に置いていない・通信が無い)ときは、その回だけ写真を除いて出す(次の回は読み直す = 通信が戻れば出る)
  const [photoFailedAt, setPhotoFailedAt] = useState<number | null>(null)
  // ポップ体は画面を開いたときに読んでおく(出した瞬間に読み始めると、叩きつけの途中で字体が替わる)。字体の名前は styles.css の --font-party だけに持つ。
  // 写真は閉じている間も下の img が読む。読めなくてもお祝いは出す(字体は var(--font))ので、失敗は知らせない
  useEffect(() => {
    const family = getComputedStyle(document.documentElement).getPropertyValue('--font-party')
    document.fonts.load(`46px ${family}`, CELEBRATION_TEXT).catch(() => undefined)
  }, [])
  const hide = () => {
    if (ref.current?.matches(':popover-open')) ref.current.hidePopover()
    setShown(false)
  }
  useEffect(() => {
    const el = ref.current
    if (count === 0 || !el) return
    if (!el.matches(':popover-open')) el.showPopover()
    setShown(true)
    const t = setTimeout(() => {
      if (el.matches(':popover-open')) el.hidePopover()
      setShown(false)
    }, LIFE_MS)
    return () => clearTimeout(t)
  }, [count])
  return (
    <>
      {/* 読み上げはいつもある領域に入れる(出したときだけ中身を入れる)。絵の方は読み上げない */}
      <p role="status" className="visually-hidden">
        {shown ? CELEBRATION_TEXT : ''}
      </p>
      <div ref={ref} popover="manual" className="celebrate" aria-hidden="true" style={vars({ '--life': ms(LIFE_MS) })}>
        {/* 出すたびに作り直して、アニメーションを頭から流す。閉じている間も写真は読んでおく */}
        <div key={count} className="celebrate-stage">
          <div className="board">
            <div className="glowbox">
              <div className="sky">
                <div className="rays" />
                <div className="halo" />
              </div>
              <div className="speed" />
              <div className="wave" style={vars({ '--at': '250ms' })} />
              <div className="wave" style={vars({ '--at': '500ms' })} />
              {BOKEH.map((v, i) => (
                <i key={i} className="bokeh" style={vars(v)} />
              ))}
              {SPARK.map((v, i) => (
                <span key={i} className="spark" style={vars(v)}>
                  ✦
                </span>
              ))}
              <div className="flash" />
            </div>
            <div className="party-center" onClick={hide}>
              {/* 押して閉じるのは見える人の近道(LIFE_MS で必ず閉じる)。読み上げ・キーボードには上の status で知らせる */}
              <div className="title">
                <span className="back">{lines}</span>
                <span className="front">{lines}</span>
              </div>
              <div className="scene">
                <Church />
                {photoFailedAt !== count && <img className="couple" src={PHOTO} alt="" onError={() => setPhotoFailedAt(count)} />}
              </div>
            </div>
          </div>
          {BURST.map((v, i) => (
            <span key={`b${i}`} className="heart burst" style={vars(v)}>
              ♥
            </span>
          ))}
          {FLOAT.map((v, i) => (
            <span key={`f${i}`} className="heart float" style={vars(v)}>
              ♥
            </span>
          ))}
        </div>
      </div>
    </>
  )
}
