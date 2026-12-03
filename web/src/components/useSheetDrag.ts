// 下から出るシートを、つまみと題(つかむ所)で下へ引いて閉じる(iPhone のシートと同じ。見た目.md §5)。
// 引いている間はシートが指に付いて動き、SHEET_CLOSE_PX 以上引いて離したら閉じ、届かなければ元の位置に戻す(戻す動きは CSS の transition)。
// OS が引くのを取り消した(pointercancel)ときは閉じずに戻す。シートが閉じたら(open が変わったら)引いている途中の状態を捨てる。
// 引き始めた 1 本の指だけを見る(ほかの指は無視)。引いた後のクリック(つかむ所で押してシートの外で離す)では閉じない
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { sheetDragCloses } from '../lib/sheet'

/** これより動いたら「引いた」とみなし、その後のクリックを捨てる(px) */
const DRAG_SLOP_PX = 4

/** open = シートが開いているか。handle = つかむ所に付ける。style = シートに付ける。clickAfterDrag = シートの onClick の前に呼び、引いた後のクリックなら真(1 回で消える) */
export function useSheetDrag(open: boolean, onClose: () => void) {
  const start = useRef({ x: 0, y: 0 })
  const pointer = useRef<number | null>(null)
  const dragged = useRef(false)
  const [dy, setDy] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setDy(0)
    setDragging(false)
  }
  // 開くたびに前に開いていた間の ref を捨てる(state は上の描画の中で捨てる)。引いて閉じたときはクリックが来ず「引いた後のクリック」の印が残り、
  // 次に開いたシートの外を押しても閉じなくなる。引いている途中に閉じたときは指の ref が残る
  useEffect(() => {
    if (!open) return
    pointer.current = null
    dragged.current = false
  }, [open])
  // 引いているかは ref で見る(state は次の描画まで古いので、速い動きの最初のイベントを取りこぼす)
  const mine = (e: PointerEvent<HTMLElement>) => pointer.current !== null && e.pointerId === pointer.current
  const reset = () => {
    pointer.current = null
    setDragging(false)
    setDy(0)
  }
  const style: CSSProperties | undefined = dy === 0 && !dragging ? undefined : { translate: `0 ${dy}px`, transition: dragging ? 'none' : undefined }
  return {
    style,
    clickAfterDrag: () => {
      const was = dragged.current
      dragged.current = false
      return was
    },
    handle: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        // 引いている途中のほかの指は無視する
        if (pointer.current !== null) return
        start.current = { x: e.clientX, y: e.clientY }
        pointer.current = e.pointerId
        dragged.current = false
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        if (!mine(e)) return
        if (Math.abs(e.clientX - start.current.x) + Math.abs(e.clientY - start.current.y) > DRAG_SLOP_PX) dragged.current = true
        setDy(Math.max(0, e.clientY - start.current.y))
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        if (!mine(e)) return
        reset()
        if (sheetDragCloses(Math.max(0, e.clientY - start.current.y))) onClose()
      },
      onPointerCancel: (e: PointerEvent<HTMLElement>) => {
        if (mine(e)) reset()
      },
    },
  }
}
