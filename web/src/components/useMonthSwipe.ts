// 画面(Screen の main)を左右にはらって月を送る(見た目.md の表 MW)。‹ › のボタンはそのまま残す(はらうだけにしない = 手引き swipe-to-reveal の Accessibility)。
// 縦の動きはブラウザのスクロールのまま(main の touch-action: pan-y)。横に動く所(ToDo の並び・絞り込みの札)・入力欄・小窓から始めた指は見ない(MW6)
import { useEffect, useLayoutEffect, useRef } from 'react'
import { addMonths } from '../../shared/dates'
import { recentSpeed, SPEED_WINDOW_MS, swipeAxis, swipeResult, swipeStep } from '../lib/monthSwipe'
import type { MonthNav } from './useMonthParam'

/** はらう指を見ない所: 入力欄・小窓・横に動く入れ物の中 */
function ignoresSwipe(target: EventTarget | null, root: HTMLElement): boolean {
  if (!(target instanceof Element)) return true
  if (target.closest('input, select, textarea, dialog, [role="slider"], [data-noswipe]')) return true
  for (let n: Element | null = target; n && n !== root; n = n.parentElement) {
    const x = getComputedStyle(n).overflowX
    if (x === 'auto' || x === 'scroll') return true
  }
  return false
}

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** nav を渡すと、返す ref の要素を左右にはらって月を送れる。nav が無ければ何もしない */
export function useMonthSwipe(nav: MonthNav | undefined) {
  const ref = useRef<HTMLElement>(null)
  const navRef = useRef(nav)
  useLayoutEffect(() => {
    navRef.current = nav
  })
  const enabled = nav !== undefined
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    let s: { id: number; x: number; y: number; axis: 'x' | 'y' | null; dx: number; points: { x: number; t: number }[] } | null = null
    let swallowClick = false

    const canNext = () => {
      const n = navRef.current
      return n !== undefined && n.month < n.latest
    }
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || ignoresSwipe(e.target, el)) return
      s = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, dx: 0, points: [{ x: e.clientX, t: e.timeStamp }] }
    }
    const move = (e: PointerEvent) => {
      if (!s || e.pointerId !== s.id) return
      const dx = e.clientX - s.x
      s.points.push({ x: e.clientX, t: e.timeStamp })
      // 速さを測るのに要る分だけ残す
      while (s.points.length > 2 && e.timeStamp - (s.points[1]?.t ?? e.timeStamp) > SPEED_WINDOW_MS) s.points.shift()
      if (s.axis === null) {
        s.axis = swipeAxis(dx, e.clientY - s.y)
        if (s.axis === 'x') el.setPointerCapture(s.id)
      }
      if (s.axis !== 'x') return
      // 送れない向き(今月より先)には少しも動かさない(MW5。2026-12-04 利用者「次の月がない時には進むフリック一切できないようにしたい」)
      s.dx = swipeStep(dx) === 1 && !canNext() ? 0 : dx
      el.style.transform = `translateX(${s.dx}px)`
    }
    const up = (e: PointerEvent) => {
      if (!s || e.pointerId !== s.id) return
      const { axis, dx } = s
      const vx = recentSpeed([...s.points, { x: e.clientX, t: e.timeStamp }])
      s = null
      if (axis !== 'x') return
      swallowClick = true // はらった指を離した所のリンク・ボタンを押したことにしない
      const step = swipeResult({ dx, vx, width: el.clientWidth, canNext: canNext() })
      const n = navRef.current
      if (step === null || n === undefined) {
        el.style.transform = ''
        if (!reduceMotion()) el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.7,.2,1)' })
        return
      }
      const w = el.clientWidth
      const go = () => {
        el.style.transform = ''
        n.go(addMonths(n.month, step))
        if (!reduceMotion())
          el.animate([{ transform: `translateX(${step * w * 0.35}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' })
      }
      if (reduceMotion()) return go()
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: `translateX(${-step * w}px)`, opacity: 0 }], { duration: 160, easing: 'ease-in' }).finished.then(go, go)
    }
    const cancel = (e: PointerEvent) => {
      if (!s || e.pointerId !== s.id) return
      s = null
      el.style.transform = ''
    }
    const click = (e: MouseEvent) => {
      if (!swallowClick) return
      swallowClick = false
      e.preventDefault()
      e.stopPropagation()
    }
    // はらった後の click は離した直後に 1 回だけ来る。来なければ次の押しで忘れる
    const forget = () => {
      swallowClick = false
    }
    // リンク・画像を引きずる動き(ドラッグ&ドロップ)にしない(始まると指の動きが届かなくなる)
    const noDrag = (e: DragEvent) => e.preventDefault()
    el.addEventListener('dragstart', noDrag)
    el.addEventListener('pointerdown', forget, { capture: true })
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    el.addEventListener('click', click, { capture: true })
    return () => {
      el.removeEventListener('dragstart', noDrag)
      el.removeEventListener('pointerdown', forget, { capture: true })
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      el.removeEventListener('click', click, { capture: true })
      el.style.transform = ''
    }
  }, [enabled])
  return ref
}
