// i のボタンと、押すと出る小さな説明(2026-11-20 ユーザー指示: 操作の説明は画面に常に出さず、どうしても要るものだけここにしまう)。
// popover="auto" なので、外を押す・Esc で閉じる。ボタンとの結びは popovertarget(暗黙の anchor)で、置き場は CSS の .infotip
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Icon'

/** label = ボタンの読み上げ(何の説明か)。children = 説明の中身 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  const tip = useRef<HTMLDivElement>(null)
  // 小窓(showModal の dialog)の中で説明を開いて Esc を押すと、WebKit は説明と一緒に小窓も閉じる(入力が消える。2026-11-20 に確かめた)。
  // 説明が開いているときの Esc は説明だけを閉じ、小窓へ渡さない。Safari は押したボタンに focus を移さず、Esc は入力欄などに届くので、
  // focus の場所によらないよう window で先に(capture)受ける。受けるのは説明が開いている間だけ(ほかの Esc の扱いを止めない)。
  // 日本語の変換を Esc で取り消すとき(isComposing)は変換に渡す
  useEffect(() => {
    const el = tip.current
    if (!el) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      el.hidePopover()
    }
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === 'open') window.addEventListener('keydown', onKeyDown, true)
      else window.removeEventListener('keydown', onKeyDown, true)
    }
    el.addEventListener('toggle', onToggle)
    return () => {
      el.removeEventListener('toggle', onToggle)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])
  return (
    <>
      <button className="iconbtn infobtn" type="button" popoverTarget={id} aria-label={label}>
        <Icon name="info" size={18} />
      </button>
      <div ref={tip} id={id} popover="auto" className="infotip" role="note" aria-label={label}>
        {children}
      </div>
    </>
  )
}
