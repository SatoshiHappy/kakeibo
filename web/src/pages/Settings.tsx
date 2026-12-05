// 設定(下のタブの 5 つ目。基盤 §2.2: たまに使う機能と設定をしまう。2026-11-17 ユーザーが上の帯の案 10 を採用)
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { Screen, TopBar } from '../components/Shell'
import { refetchHome, useBadgeCounts } from '../lib/home'
import { pushState, turnOffPush, turnOnPush, type PushState } from '../lib/push'
import { useApiQuery } from '../lib/query'

/** 通知の行の下に出す説明(受け取れない・止められているとき。受け取っている・いないときは出さない) */
const PUSH_NOTES: Partial<Record<PushState, string>> = {
  unsupported: '通知は、ホーム画面に追加したアプリで使えます。',
  denied: '通知が止められています。iPhone の設定アプリの「通知」で許可してください。',
}

/**
 * この iPhone で ToDo の完了の通知を受け取る(2026-12-05 利用者の回答「設定の画面に行を足す」。前は ToDo の追加シートの中にあった)。
 * 購読は押したときだけ作る(iOS の決まり = lib/push.ts)。受け取れるかはホームの家族の印(canNotify)にも出るので、変えたらホームを読み直す
 */
function PushRow() {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    pushState()
      .then((s) => live && setState(s))
      .catch((e: unknown) => {
        console.error('push_state_failed', e)
        if (live) setState('off')
      })
    return () => {
      live = false
    }
  }, [])
  const change = async (on: boolean) => {
    setBusy(true)
    setError(null)
    try {
      setState(on ? await turnOnPush() : await turnOffPush())
    } catch (e) {
      console.error(on ? 'push_enable_failed' : 'push_disable_failed', e)
      setError(on ? '通知を受け取れるようにできませんでした。通信のある所でもう一度押してください。' : '通知を止められませんでした。通信のある所でもう一度押してください。')
      return
    } finally {
      setBusy(false)
    }
    // 家族の印(canNotify)を読み直す。読めなくても切り替えは済んでいる(次に開いたときに読み直す)
    await refetchHome().catch((e: unknown) => console.error('home_refetch_failed', e))
  }
  const note = error ?? (state && PUSH_NOTES[state])
  return (
    <>
      <label className="lrow switch-row">
        <span className="mi">
          <Icon name="bell" />
          通知を受け取る
        </span>
        <input type="checkbox" role="switch" checked={state === 'on'} disabled={state === null || state === 'unsupported' || busy} onChange={(e) => void change(e.currentTarget.checked)} />
      </label>
      {note && (
        <p className="lnote" role={error ? 'alert' : undefined}>
          {note}
        </p>
      )}
    </>
  )
}

export function Settings() {
  const me = useApiQuery('GET /api/me', {})
  const { review } = useBadgeCounts()
  return (
    <Screen label="設定" tabs top={<TopBar title="設定" />}>
      {/* 分け方: 機能の種類で分け、よく使う順に並べる(見出しで「なぜここにあるか」が分かるように。2026-11-17 ユーザー指示・似た製品と HIG の Menus) */}
      <div className="setlist">
        <section className="panel" aria-labelledby="set-month">
          <h2 id="set-month"><span>毎月</span></h2>
          <Link className="lrow" to="/review">
            <span className="mi"><Icon name="check" />要確認</span>
            {/* 設定のタブの印と同じ数(どの行の印かが分かるように) */}
            <span className="sub">{review > 0 && <b className="cnt num">{review}<span className="visually-hidden"> 件</span> </b>}›</span>
          </Link>
          <Link className="lrow" to="/import">
            <span className="mi"><Icon name="upload" />明細の取り込み</span>
            <span className="sub">›</span>
          </Link>
        </section>
        <section className="panel" aria-labelledby="set-view">
          <h2 id="set-view"><span>振り返り</span></h2>
          <Link className="lrow" to="/trend?from=settings">
            <span className="mi"><Icon name="chart" />推移</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/totals">
            <span className="mi"><Icon name="sum" />商品カテゴリごとの合計</span>
            <span className="sub">›</span>
          </Link>
        </section>
        <section className="panel" aria-labelledby="set-settings">
          <h2 id="set-settings"><span>家族で共通</span></h2>
          <Link className="lrow" to="/prefs">
            <span className="mi"><Icon name="yen" />予算</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/item-categories">
            <span className="mi"><Icon name="tag" />商品カテゴリ</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/contribution-amounts">
            <span className="mi"><Icon name="cash" />負担額</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/recurring">
            <span className="mi"><Icon name="repeat" />固定費入力</span>
            <span className="sub">›</span>
          </Link>
        </section>
        <section className="panel" aria-labelledby="set-device">
          <h2 id="set-device"><span>この iPhone</span></h2>
          <div className="lrow">
            <span className="mi">ログイン中</span>
            <span className="sub">{me.data?.displayName ?? ''}</span>
          </div>
          <PushRow />
        </section>
      </div>
    </Screen>
  )
}
