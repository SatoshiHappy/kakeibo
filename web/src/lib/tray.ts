// 送る前の写真の並び(データと照合 §2.1 の前置き)。端末の IndexedDB に置き、「送る」までアプリを閉じても残す

export type TrayPhoto = {
  /** 端末で付ける ID(送信の ID の元) */
  id: string
  blob: Blob
  /** 前の写真の続き(長いレシート)。先頭の写真では見ない */
  cont: boolean
  /** 「送る」を押した後の、送り終わっていない写真(送信待ち)。消す・続きを変えることができない */
  queued: boolean
  /** 口に断られて並びに戻った写真(表 D の D4)。もう一度「送る」か、知らせを閉じると外す */
  rejected?: boolean
}

/**
 * 写真をレシートに分ける: 写真 1 枚ごとに 1 枚。続きの印は前のレシートに足す。先頭は印があっても新しいレシート。
 * 送信待ちかどうかが前の写真と違う写真も、印があっても新しいレシート(送っている途中のレシートに後から足さない)
 */
/** 1 枚のレシートの写真(空でない並び。先頭の写真がそのレシートの送信待ちかどうかを持つ) */
export type PhotoGroup = [TrayPhoto, ...TrayPhoto[]]

export function groupPhotos(photos: TrayPhoto[]): PhotoGroup[] {
  const groups: PhotoGroup[] = []
  for (const p of photos) {
    const last = groups.at(-1)
    if (p.cont && last && last[0].queued === p.queued) last.push(p)
    else groups.push([p])
  }
  return groups
}

/** 1 枚のレシートの写真の上限(口の MAX_IMAGES と同じ値) */
export const MAX_PHOTOS_PER_RECEIPT = 10

/** この写真に「前の続き」を付けられるか: 前の写真と送信待ちかどうかが同じで、付けてもどのレシートも上限を超えない */
export function canContinue(photos: TrayPhoto[], id: string): boolean {
  const i = photos.findIndex((p) => p.id === id)
  const prev = photos[i - 1]
  const self = photos[i]
  if (!prev || !self || prev.queued !== self.queued) return false
  return groupPhotos(photos.map((p) => (p.id === id ? { ...p, cont: true } : p))).every((g) => g.length <= MAX_PHOTOS_PER_RECEIPT)
}

/** レシート 1 枚の送信の ID = 写真の ID の並びの SHA-256(同じ組み合わせは同じ下書き、変えたら別の下書き) */
export async function requestIdOf(group: TrayPhoto[]): Promise<string> {
  const bytes = new TextEncoder().encode(group.map((p) => p.id).join('\n'))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return `tray-${Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** 止まった送信の失敗(表 D の D2・D3)。status = null は通信の失敗、message はブラウザが投げた元の誤り */
export type SendFailure = { status: number | null; code: string; message: string; ms: number; bytes: number }

/** 失敗の手がかりの 1 行(例: 「通信の失敗・TypeError: Load failed・0.2 秒・0.81 MB」) */
export function failureLabel(f: SendFailure): string {
  const kind = f.status === null ? '通信の失敗' : `${f.status}`
  return [kind, f.message, `${(f.ms / 1000).toFixed(1)} 秒`, `${(f.bytes / 1_000_000).toFixed(2)} MB`].filter((x) => x !== '').join('・')
}

/**
 * 下のタブの「撮る」を押したとき、カメラを開くか(データと照合の表 CM)。撮る画面で見てほしいもの(自動読み取りの下書き・送れていないレシート)が
 * あれば、カメラを開かずに撮る画面へ移る(2026-12-04 利用者「下書きがある時は、下書きが見られる画面に飛ぼう」)
 */
export function tabOpensCamera(draftCount: number, needsLook: boolean): boolean {
  return draftCount === 0 && !needsLook
}
