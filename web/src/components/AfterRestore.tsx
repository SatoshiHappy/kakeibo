// 端末に残した応答を戻し終えてから画面を描く(基盤 §2.3)
import { useIsRestoring } from '@tanstack/react-query'
import type { ReactNode } from 'react'

/**
 * 端末に残した応答を戻し終えてから画面を描く(戻すのは IndexedDB の読み込み 1 回)。
 * 戻している間に作った query の observer は、戻した応答も「開いた後に取った」(isFetchedAfterMount)と数えるので、
 * 入力の初めの値を開いた後の応答から作る規則(表 E・支出を直す画面)が崩れる。描かない間は HTML の地の色だけが出る
 */
export function AfterRestore({ children }: { children: ReactNode }) {
  return useIsRestoring() ? null : children
}
