// 画面の部品が描く途中に投げた誤りを受ける画面(基盤 表 BF の BF4。React Router の既定の誤りの画面の代わり)。
// index.html の守りと同じ文・同じ 2 つの道(開き直す = Service Worker を通る、ログインし直す = 表 K の K2 と同じ印で網から読む)と誤りの名前を出す
import { useEffect } from 'react'
import { useRouteError } from 'react-router'
import { errorName } from '../lib/errorName'
import { loginReloadUrl } from '../lib/login'

export function ScreenError() {
  const error = useRouteError()
  useEffect(() => {
    console.error('screen_error', error)
    // 抜け出す道を出したので、index.html の守りは重ねない
    document.documentElement.setAttribute('data-drawn', '')
  }, [error])
  const login = new URL(loginReloadUrl(location.origin + '/'))
  return (
    <div className="boot-failed" role="alert">
      <p>画面を開けませんでした。</p>
      <a className="boot-failed-open" href="/">
        開き直す
      </a>
      <a className="boot-failed-open" href={login.pathname + login.search}>
        ログインし直す
      </a>
      <p className="boot-failed-error">{errorName(error)}</p>
    </div>
  )
}
