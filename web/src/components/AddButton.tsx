/**
 * 一覧の箱の下の帯(.cfoot)の右に置く「＋ 追加」。どの画面も同じ字と形(見た目.md §6b)。何を足すかは読み上げの名前で伝える。
 * label: 種類の違う行を足す 2 つ目の入り口だけ字を変える(手で入力の「− 返金」。「＋ 追加」の左隣に並べる = 2026-12-03 利用者「追加ボタンの隣に並べれば？」)
 */
export function AddButton({ what, onClick, disabled = false, label = '＋ 追加' }: { what: string; onClick: () => void; disabled?: boolean; label?: string }) {
  return (
    <button className="softbtn add" type="button" aria-label={`${what}を追加`} disabled={disabled} onClick={onClick}>
      {label}
    </button>
  )
}
