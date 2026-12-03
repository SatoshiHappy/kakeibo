// 直すシートで、開いた後の応答を待つ間・取れなかった時の中身(基盤 表 E の E2・E3)。題はシートの題(components/Sheet.tsx)

export function EditWaiting({ failed, onClose }: { failed: boolean; onClose: () => void }) {
  return (
    <>
      {/* 読み込み中から読めなかったに変わったことを読み上げる */}
      <p className="note" role="status">
        {failed ? '読み込めませんでした。通信のある所で開き直してください。' : '読み込み中…'}
      </p>
      <div className="sheet-actions one">
        <button className="cancel" type="button" onClick={onClose}>
          やめる
        </button>
      </div>
    </>
  )
}
