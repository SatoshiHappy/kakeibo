// 確かめのシート(押すとすぐ決まる操作・消す・捨てるの前に出す。2026-11-17 ユーザー回答「操作をそろえたい」)
import { useEffect, useRef } from 'react'
import { Sheet } from './Sheet'

/** 「やめる」を先に置き、そこに目を当てる(続けて押しても決まらない)。danger = 消す・捨てるなど赤い操作 */
export function Confirm(props: { open: boolean; title: string; body: string; action: string; busy: boolean; danger?: boolean; onAction: () => void; onClose: () => void }) {
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (props.open) keep.current?.focus()
  }, [props.open])
  return (
    <Sheet open={props.open} title={props.title} onClose={props.onClose}>
      <p className="note">{props.body}</p>
      <div className="sheet-actions">
        <button ref={keep} className="cancel" type="button" onClick={props.onClose}>
          やめる
        </button>
        <button className={props.danger ? 'pbtn dangerfill' : 'pbtn'} type="button" disabled={props.busy} onClick={props.onAction}>
          {props.action}
        </button>
      </div>
    </Sheet>
  )
}
