/** 一覧の箱の下の帯(.cfoot)の右に置く「＋ 追加」。どの画面も同じ字と形(見た目.md §6b)。何を足すかは読み上げの名前で伝える */
export function AddButton({ what, onClick, disabled = false }: { what: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button className="softbtn add" type="button" aria-label={`${what}を追加`} disabled={disabled} onClick={onClick}>
      ＋ 追加
    </button>
  )
}
