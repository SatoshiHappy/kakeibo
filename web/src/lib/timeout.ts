// 端末の置き場(IndexedDB)の読み書きを待つ上限。WebKit の IndexedDB は答えないことがあり、待ち続けると画面が止まる

/** p が ms 以内に終わらなければ fallback で終える(p のその後の結果は使わない)。先に終わったらタイマーを片付ける */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
