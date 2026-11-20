// 直す小窓の中身(基盤 表 E)。直す入力の初めの値は、画面を開いた後に取った応答から作る(基盤 §2.3)
import { useState } from 'react'

/** 開いた後の取得。失敗を届いたより先に見る(表 E の結果の優先順) */
export type Fetched = 'waiting' | 'failed' | 'fresh'

export const fetchedOf = (q: { isError: boolean; isFetchedAfterMount: boolean }): Fetched =>
  q.isError ? 'failed' : q.isFetchedAfterMount ? 'fresh' : 'waiting'

/** opened = 開いた小窓(null = 閉じている・'new' = 足す・数 = 直す相手の id)。started = 入力を出した時に覚えた相手 */
export type EditState<T> = { opened: number | 'new' | null; started: T | null }

export type EditView<T> = { kind: 'closed' } | { kind: 'new' } | { kind: 'waiting' } | { kind: 'failed' } | { kind: 'edit'; item: T }

/** 表 E。items = 今の応答の一覧 */
export function editView<T extends { id: number }>(state: EditState<T>, items: readonly T[] | undefined, fetched: Fetched): EditView<T> {
  if (state.opened === null) return { kind: 'closed' }
  if (state.opened === 'new') return { kind: 'new' } // E1
  if (state.started !== null) return { kind: 'edit', item: state.started } // E6
  if (fetched === 'failed') return { kind: 'failed' } // E3
  if (fetched === 'waiting') return { kind: 'waiting' } // E2
  const item = items?.find((i) => i.id === state.opened)
  return item ? { kind: 'edit', item } : { kind: 'closed' } // E4・E5
}

/** 描いた中身に state を合わせる: 入力を出した時(E4)の相手を覚え、相手が無くて閉じた(E5)なら閉じた state に戻す。変えることが無ければ同じ state を返す */
export function settle<T>(state: EditState<T>, view: EditView<T>): EditState<T> {
  if (view.kind === 'edit' && state.started === null) return { opened: state.opened, started: view.item }
  if (view.kind === 'closed' && state.opened !== null) return { opened: null, started: null }
  return state
}

/** 直す小窓の開け閉めと中身。入力を出した時(E4)の相手を覚え、開いている間はそれを使う(E6) */
export function useEditTarget<T extends { id: number }>(items: readonly T[] | undefined, fetched: Fetched) {
  const [state, setState] = useState<EditState<T>>({ opened: null, started: null })
  const view = editView(state, items, fetched)
  // 描画のうちに覚える(React の「前の描画の値を覚える」形。effect で覚えると 1 回新しい値で描く)
  const next = settle(state, view)
  if (next !== state) setState(next)
  return {
    view,
    open: (opened: number | 'new') => setState({ opened, started: null }),
    close: () => setState({ opened: null, started: null }),
  }
}
