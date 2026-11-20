// 直す小窓(基盤 表 E)の <dialog> の開け閉めと、入力が出た時のフォーカス
import { useEffect, useRef } from 'react'
import type { EditView } from '../lib/editView'
import { useModal } from './useModal'

/** onOpen = 開くたびに 1 回(誤りの表示を消す・送信の ID を作る)。first = 入力が出た時にフォーカスする欄 */
export function useEditDialog<T>(view: EditView<T>, onOpen: () => void) {
  const open = view.kind !== 'closed'
  const ready = view.kind === 'new' || view.kind === 'edit'
  const onOpenRef = useRef(onOpen)
  useEffect(() => {
    onOpenRef.current = onOpen
  })
  // showModal より前に onOpen を呼ぶ(useModal の effect より先に宣言する)
  useEffect(() => {
    if (open) onOpenRef.current()
  }, [open])
  const ref = useModal(open)
  const first = useRef<HTMLInputElement>(null)
  // 入力が出た時(開いた時か、開いた後の応答が届いた時)に最初の欄へ
  useEffect(() => {
    if (ready) first.current?.focus()
  }, [ready])
  return { ref, first, ready }
}
