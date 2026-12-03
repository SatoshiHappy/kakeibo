// 下から出るシートを、つまみと題(つかむ所)で下へ引いて閉じる(iPhone のシートと同じ。見た目.md §5)。
// 引いている間はシートが指に付いて動き、SHEET_CLOSE_PX 以上引いて離したら閉じ、届かなければ元の位置に戻す(戻す動きは CSS の transition)。
// OS が引くのを取り消した(pointercancel)・つかむ所が消えた(シートが閉じた)ときは閉じずに戻す
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { sheetDragCloses } from '../lib/sheet'

/** open = シートが開いているか(閉じたら引いている途中の状態を捨てる)。handle = つかむ所に付ける。style = シートに付ける */
export function useSheetDrag(open: boolean, onClose: () => void) {
  const start = useRef(0)
  const [dy, setDy] = useState(0)
  const [dragging, setDragging] = useState(false)
  // 開け閉めが変わったら、引いている途中の状態を捨てる(閉じた後に次に開いたシートがずれたまま出ない)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setDy(0)
    setDragging(false)
  }
  const reset = () => {
    setDragging(false)
    setDy(0)
  }
  const style: CSSProperties | undefined = dy === 0 && !dragging ? undefined : { translate: `0 ${dy}px`, transition: dragging ? 'none' : undefined }
  return {
    style,
    handle: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        start.current = e.clientY
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        if (dragging) setDy(Math.max(0, e.clientY - start.current))
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        if (!dragging) return
        reset()
        if (sheetDragCloses(Math.max(0, e.clientY - start.current))) onClose()
      },
      onPointerCancel: reset,
      onLostPointerCapture: () => {
        if (dragging) reset()
      },
    },
  }
}
