// 下から出るシート(見た目.md §5)。小窓は全部これで出す(シートごとに振る舞いを変えない):
// - つまみと題(つかむ所)を下へ引いて閉じる(useSheetDrag)・シートの外(暗い所)を押して閉じる(シートの余白を押しても閉じない = isBackdropPoint)
// - 開いたときは入力欄に合わせない(キーボードを出さない。欄を押して入れる)。<dialog> に autofocus があると showModal は中の入力欄でなく dialog に合わせる
//   (HTML の dialog の focusing steps)ので、開く前に付けておく。ボタンに合わせたいシート(確かめの「やめる」)は開いた後に自分で合わせる
// - 中身は開いている間だけ描く(閉じて開き直したとき、前の入力・誤りを残さない)
import { useId, useLayoutEffect, type ReactNode } from 'react'
import { isBackdropPoint } from '../lib/sheet'
import { useModal } from './useModal'
import { useSheetDrag } from './useSheetDrag'

/** title = 題(つかむ所の中。dialog の名前)。onClose = 閉じたとき(Escape・引いて閉じる・外を押す・中の「やめる」) */
export function Sheet({ open, title, onClose, children }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useModal(open)
  const titleId = useId()
  const drag = useSheetDrag(open, onClose)
  useLayoutEffect(() => {
    ref.current?.setAttribute('autofocus', '')
  }, [ref])
  return (
    <dialog
      ref={ref}
      className="sheet"
      style={drag.style}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => !drag.clickAfterDrag() && e.target === e.currentTarget && isBackdropPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()) && onClose()}
    >
      {open && (
        <>
          <div className="sheet-head" {...drag.handle}>
            <div className="grab" />
            <h2 id={titleId}>{title}</h2>
          </div>
          {children}
        </>
      )}
    </dialog>
  )
}
