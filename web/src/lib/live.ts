// 開いている画面へ ToDo の変わったことを知らせる WebSocket(要求.md「家族の ToDo」のリアルタイム。口 = GET /api/live)。
// 知らせは中身を持たない('todos')。受けたら呼び手がホームを読み直す。画面が見えない間はつながず、見えたらつなぎ直す。
// 見えている間に切れて(網が切れた・DO が 1 時間で閉じた)つなぎ直したときも読み直す(切れている間の知らせは届かないため)
import { useEffect, useRef } from 'react'
import { pathOf } from './api'
import { TODO_LIVE_MESSAGE } from '../../shared/todos'

/** 切れたときにつなぎ直すまでの間(ミリ秒。回ごとに倍にし、上限で止める) */
const RETRY_FIRST_MS = 1000
const RETRY_MAX_MS = 30_000
/** 一度もつながらずに続けて切れたら、見え直すまでつなぎ直さない回数(家族から外した人・ログインの切れた画面が、断られ続けるのを繰り返さない) */
const RETRY_MAX_FAILURES = 5

export function useLiveTodos(onChange: () => void) {
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  useEffect(() => {
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = RETRY_FIRST_MS
    let failures = 0
    /** 見えている間に切れた(次につながったら読み直す) */
    let lost = false
    let stopped = false
    const open = () => {
      if (stopped || ws || document.visibilityState !== 'visible') return
      const url = new URL(pathOf('GET /api/live', {}), location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(url)
      ws = socket
      let opened = false
      socket.onopen = () => {
        opened = true
        wait = RETRY_FIRST_MS
        failures = 0
        if (lost) {
          lost = false
          changed.current()
        }
      }
      socket.onmessage = (e) => {
        if (e.data === TODO_LIVE_MESSAGE) changed.current()
      }
      socket.onclose = () => {
        if (ws === socket) ws = null
        if (stopped || document.visibilityState !== 'visible') return
        lost = true
        failures = opened ? 0 : failures + 1
        if (failures >= RETRY_MAX_FAILURES) return
        timer = setTimeout(open, wait)
        wait = Math.min(wait * 2, RETRY_MAX_MS)
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        // 見えない間の変更は知らせが来ない。見えたときの読み直しは TanStack Query がする(refetchOnWindowFocus の既定 = 見えたら取り直す)ので、つなぐだけ
        lost = false
        failures = 0
        wait = RETRY_FIRST_MS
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
