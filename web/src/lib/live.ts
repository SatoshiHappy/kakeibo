// 開いている画面へ ToDo の変わったことを知らせる WebSocket(要求.md「家族の ToDo」のリアルタイム。API = GET /api/live)。
// 知らせは中身を持たない('todos')。受けたら呼び手がホームを読み直す。画面が見えない間はつながず、見えたらつなぎ直す。
// 見えている間に切れて(ネットワークが切れた・DO が 1 時間で閉じた)つなぎ直したときも読み直す(切れている間の知らせは届かないため)
import { useEffect, useRef } from 'react'
import { pathOf } from './api'
import { TODO_LIVE_MESSAGE } from '../../shared/todos'

/** 切れたときにつなぎ直すまでの間(ミリ秒。回ごとに倍にし、上限の間でつなぎ直し続ける) */
const RETRY_FIRST_MS = 1000
const RETRY_MAX_MS = 30_000
/** この長さより長くつながっていたら、切れたときの間を最初に戻す(受けてすぐ閉じられ続けるときは間を延ばし続ける) */
const STABLE_MS = 10_000

/**
 * 切れた後、次につなぎ直すまでの間と、その次の間。STABLE_MS より長くつながっていたら最初の間に戻し、そうでなければ今の間を使って倍にする(上限 RETRY_MAX_MS)。
 * openedAt = つながった時刻(つながらずに切れたなら null)
 */
export function retryWaits(wait: number, openedAt: number | null, now: number): { now: number; next: number } {
  const use = openedAt !== null && now - openedAt > STABLE_MS ? RETRY_FIRST_MS : wait
  return { now: use, next: Math.min(use * 2, RETRY_MAX_MS) }
}

/** つなぎかけを閉じると Safari がエラーを出すので、つながってから閉じる */
function closeSocket(socket: WebSocket) {
  if (socket.readyState === WebSocket.CONNECTING) socket.onopen = () => socket.close()
  else socket.close()
}

export function useLiveTodos(onChange: () => void) {
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  useEffect(() => {
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = RETRY_FIRST_MS
    /** 見えている間に切れた(次につながったら読み直す) */
    let lost = false
    let stopped = false
    const open = () => {
      if (stopped || ws || document.visibilityState !== 'visible') return
      const url = new URL(pathOf('GET /api/live', {}), location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(url)
      ws = socket
      let openedAt: number | null = null
      socket.onopen = () => {
        openedAt = Date.now()
        if (lost) {
          lost = false
          changed.current()
        }
      }
      socket.onmessage = (e) => {
        if (e.data === TODO_LIVE_MESSAGE) changed.current()
      }
      socket.onclose = () => {
        // 見えなくなって閉じたもの・入れ替わった古いものは何もしない
        if (ws !== socket) return
        ws = null
        if (stopped || document.visibilityState !== 'visible') return
        lost = true
        const waits = retryWaits(wait, openedAt, Date.now())
        timer = setTimeout(open, waits.now)
        wait = waits.next
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        // 見えない間の変更は知らせが来ない。見えたときの読み直しは TanStack Query がする(refetchOnWindowFocus の既定 = 見えたら取り直す)ので、つなぐだけ
        lost = false
        wait = RETRY_FIRST_MS
        open()
      } else {
        clearTimeout(timer)
        const socket = ws
        ws = null
        if (socket) closeSocket(socket)
      }
    }
    open()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      if (ws) closeSocket(ws)
    }
  }, [])
}
