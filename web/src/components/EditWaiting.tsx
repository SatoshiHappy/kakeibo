// 直す小窓で、開いた後の応答を待つ間・取れなかった時の中身(基盤 表 E の E2・E3)。見出しは小窓の名前(aria-labelledby)になる

export function EditWaiting({ title, titleId, failed, onClose }: { title: string; titleId: string; failed: boolean; onClose: () => void }) {
  return (
    <>
      <h2 id={titleId}>{title}</h2>
      {/* 読み込み中から読めなかったに変わったことを読み上げる */}
      <p className="note" role="status">
        {failed ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}
      </p>
      <div className="sheet-actions one">
        <button className="sbtn" type="button" onClick={onClose}>
          やめる
        </button>
      </div>
    </>
  )
}
