// 開いている画面へ ToDo の変わったことを知らせる WebSocket(要求.md「家族の ToDo」のリアルタイム。口 = GET /api/live)。
// 知らせは中身を持たない('todos')。受けたら呼び手がホームを読み直す。画面が見えない間はつながず、見えたら読み直してつなぎ直す
import { useEffect, useRef } from 'react'
import { pathOf } from './api'
import { TODO_LIVE_MESSAGE } from '../../shared/todos'

/** 切れたときにつなぎ直すまでの間(ミリ秒。回ごとに倍にし、上限で止める) */
const RETRY_FIRST_MS = 1000
const RETRY_MAX_MS = 30_000

export function useLiveTodos(onChange: () => void) {
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  useEffect(() => {
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = RETRY_FIRST_MS
    let stopped = false
    const open = () => {
      if (stopped || ws || document.visibilityState !== 'visible') return
      const url = new URL(pathOf('GET /api/live', {}), location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(url)
      ws = socket
      socket.onopen = () => (wait = RETRY_FIRST_MS)
      socket.onmessage = (e) => {
        if (e.data === TODO_LIVE_MESSAGE) changed.current()
      }
      socket.onclose = () => {
        if (ws === socket) ws = null
        if (stopped || document.visibilityState !== 'visible') return
        timer = setTimeout(open, wait)
        wait = Math.min(wait * 2, RETRY_MAX_MS)
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        // 見えない間の変更は知らせが来ない。見えたときの読み直しは TanStack Query がする(refetchOnWindowFocus の既定 = 見えたら取り直す)ので、つなぐだけ
        open()
      } else {
        clearTimeout(timer)
        ws?.close()
        ws = null
      }
    }
    open()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      // つなぎかけを閉じると Safari が誤りを出すので、つながってから閉じる
      if (ws?.readyState === WebSocket.CONNECTING) ws.onopen = () => ws?.close()
      else ws?.close()
    }
  }, [])
}
