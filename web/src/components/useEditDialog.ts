// 直す小窓(基盤 表 E)の開け閉めの状態。シートそのものは components/Sheet.tsx(開いたときは入力欄に合わせない = 見た目.md §5)
import { useLayoutEffect, useRef } from 'react'
import type { EditView } from '../lib/editView'

/** onOpen = 開くたびに 1 回(誤りの表示を消す・送信の ID を作る)。open = シートを開くか。ready = 入力を出せるか */
export function useEditDialog<T>(view: EditView<T>, onOpen: () => void) {
  const open = view.kind !== 'closed'
  const ready = view.kind === 'new' || view.kind === 'edit'
  const onOpenRef = useRef(onOpen)
  useLayoutEffect(() => {
    onOpenRef.current = onOpen
  })
  // シートが開く(Sheet の showModal = 子の effect)より前・描く前に呼ぶ(前の誤りを一瞬も出さない)
  useLayoutEffect(() => {
    if (open) onOpenRef.current()
  }, [open])
  return { open, ready }
}
