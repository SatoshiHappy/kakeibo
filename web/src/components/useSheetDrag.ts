// 下から出るシートを、上の「つかむ所」(バーと見出し)で下へ引いて閉じる(iPhone のシートと同じ。見た目.md §6)。
// 引いている間はシートが指に付いて動き、SHEET_CLOSE_PX 以上引いて離したら閉じ、届かなければ元の位置に戻す(戻す動きは CSS の transition)
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'

/** 閉じるのに引く長さ(px) */
export const SHEET_CLOSE_PX = 80

/** 引いた長さ dy(下が正)で離したら閉じるか */
export const sheetDragCloses = (dy: number) => dy >= SHEET_CLOSE_PX

/** handle = つかむ所に付ける。style = シートに付ける */
export function useSheetDrag(onClose: () => void) {
  const start = useRef<number | null>(null)
  const [dy, setDy] = useState(0)
  const [dragging, setDragging] = useState(false)
  const end = (e: PointerEvent<HTMLElement>) => {
    if (start.current === null) return
    const moved = Math.max(0, e.clientY - start.current)
    start.current = null
    setDragging(false)
    setDy(0)
    if (sheetDragCloses(moved)) onClose()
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
        if (start.current !== null) setDy(Math.max(0, e.clientY - start.current))
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  }
}
