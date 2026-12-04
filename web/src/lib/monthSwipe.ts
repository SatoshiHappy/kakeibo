// 画面を左右にはらって月を送る(見た目.md の表 MW。2026-12-04 利用者「左右フリックで月の画面移動できるようにしたい」→ 問いの答え「月の帯のある画面全部」)。
// 計算だけ(DOM を持たない)。指の動きを受けて画面を動かすのは components/useMonthSwipe.ts

/** 向きを決める前に待つ動き(px)。これより小さい動きは押しただけとみなす */
export const SWIPE_SLOP = 10
/** 横とみなす: 横の動きが縦の何倍より大きいか(斜めのスクロールで月が変わらないように) */
const SIDEWAYS_RATIO = 1.3
/** 送る: 画面の幅のこの割合を超えてはらったら */
const COMMIT_SHARE = 0.25
/** 送る: これより速く(px/ms)はらったら、短くても */
const COMMIT_SPEED = 0.5
/** 送れない向き(今月より先)は、指の動きのこの割合だけ動いて戻る */
export const BLOCKED_PULL = 0.25

/** 指の向き(MW1・MW2)。まだ決められなければ null */
export function swipeAxis(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return null
  return Math.abs(dx) > Math.abs(dy) * SIDEWAYS_RATIO ? 'x' : 'y'
}

/** はらった向きの月の差: 左へ(dx が負) = 次の月 = +1、右へ = 前の月 = -1 */
export const swipeStep = (dx: number): 1 | -1 => (dx < 0 ? 1 : -1)

/** 指を離したとき(MW3〜MW5): 送る月の差か、送らない(null)。canNext = 次の月へ進めるか(今月より先は進めない) */
export function swipeResult({ dx, ms, width, canNext }: { dx: number; ms: number; width: number; canNext: boolean }): 1 | -1 | null {
  const step = swipeStep(dx)
  if (step === 1 && !canNext) return null
  const far = Math.abs(dx) > width * COMMIT_SHARE
  const fast = Math.abs(dx) / Math.max(1, ms) > COMMIT_SPEED
  return far || fast ? step : null
}
