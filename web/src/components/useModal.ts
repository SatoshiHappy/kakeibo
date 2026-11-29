// <dialog> の開け閉め(確かめの小窓・写真の大きな表示)
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { api } from '../lib/query'

const subscribeAuth = (cb: () => void) => {
  const off = api.onAuthState(cb)
  return () => void off()
}

/**
 * open に合わせて <dialog> を開け閉めする(showModal で前面に出し、裏の画面を押せなくする)。
 * 表 K のメンテナンスの間は開かずに待ち、抜けたら開く(メンテナンスの小窓より前に出さない。開いていた小窓はそのまま)
 */
export function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null)
  const maintenance = useSyncExternalStore(subscribeAuth, api.authState) === 'maintenance'
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !maintenance && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open, maintenance])
  return ref
}
