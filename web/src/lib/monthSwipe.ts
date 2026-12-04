// 画面を左右にはらって月を送る(見た目.md の表 MW。2026-12-04 利用者「左右フリックで月の画面移動できるようにしたい」→ 問いの答え「月の帯のある画面全部」)。
// 計算だけ(DOM を持たない)。指の動きを受けて画面を動かすのは components/useMonthSwipe.ts

/** 向きを決める前に待つ動き(px)。これより小さい動きは押しただけとみなす */
export const SWIPE_SLOP = 10
// 2026-12-04 利用者「過去に戻るフリックも効きにくくなってる」で緩めた(1.3 倍・1/4・平均の速さ 0.5 → 1.15 倍・1/5・離す直前の速さ 0.35)
/** 横とみなす: 横の動きが縦の何倍より大きいか(斜めのスクロールで月が変わらないように。親指は弧を描くので少し斜めでも横に) */
const SIDEWAYS_RATIO = 1.15
/** 送る: 画面の幅のこの割合を超えてはらったら */
const COMMIT_SHARE = 0.2
/** 送る: 離す直前の速さ(px/ms)がこれより速く、はらった向きに動いていたら、短くても */
const COMMIT_SPEED = 0.35
/** 離す直前の速さを測る長さ(ms) */
export const SPEED_WINDOW_MS = 100

/** 指の向き(MW1・MW2)。まだ決められなければ null */
export function swipeAxis(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return null
  return Math.abs(dx) > Math.abs(dy) * SIDEWAYS_RATIO ? 'x' : 'y'
}

/** はらった向きの月の差: 左へ(dx が負) = 次の月 = +1、右へ = 前の月 = -1 */
export const swipeStep = (dx: number): 1 | -1 => (dx < 0 ? 1 : -1)

/**
 * 指を離したとき(MW3〜MW5): 送る月の差か、送らない(null)。vx = 離す直前の横の速さ(px/ms。左が負)。
 * canNext = 次の月へ進めるか(今月より先は進めない)
 */
export function swipeResult({ dx, vx, width, canNext }: { dx: number; vx: number; width: number; canNext: boolean }): 1 | -1 | null {
  const step = swipeStep(dx)
  if (step === 1 && !canNext) return null
  const far = Math.abs(dx) > width * COMMIT_SHARE
  // 速さは、はらった向きと同じ向きに動いていたときだけ数える(行きすぎて戻した指では送らない)
  const fast = Math.sign(vx) === Math.sign(dx) && Math.abs(vx) > COMMIT_SPEED
  return far || fast ? step : null
}

/** 離す直前の横の速さ(px/ms): 最後の SPEED_WINDOW_MS の間の指の位置の点から測る */
export function recentSpeed(points: readonly { x: number; t: number }[]): number {
  const last = points.at(-1)
  if (!last) return 0
  const first = points.find((p) => last.t - p.t <= SPEED_WINDOW_MS) ?? last
  return last.t === first.t ? 0 : (last.x - first.x) / (last.t - first.t)
}
