// 端末に残した応答を戻し終えてから画面を描く(基盤 §2.3)
import { useIsRestoring } from '@tanstack/react-query'
import type { ReactNode } from 'react'

/**
 * 端末に残した応答を戻し終えてから画面を描く(戻すのは IndexedDB の読み込み 1 回)。
 * 戻している間に作った query の observer は、戻した応答も「開いた後に取った」(isFetchedAfterMount)と数えるので、
 * 入力の初めの値を開いた後の応答から作る規則(表 E・支出を直す画面)が崩れる。
 * 待つのは長くても RESTORE_TIMEOUT_MS(query.ts)。待つ間は回る印を出す(すぐ終わる時はちらつかないよう、CSS で少し遅らせて出す)
 */
export function AfterRestore({ children }: { children: ReactNode }) {
  if (!useIsRestoring()) return children
  return (
    <div className="restoring">
      <progress className="spinner" aria-label="読み込み中" />
    </div>
  )
}
