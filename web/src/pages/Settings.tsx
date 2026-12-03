// 設定(下のタブの 5 つ目。基盤 §2.2: たまに使う機能と設定をしまう。2026-11-17 ユーザーが上の帯の案 10 を採用)
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { Screen, TopBar } from '../components/Shell'
import { useBadgeCounts } from '../lib/home'
import { useApiQuery } from '../lib/query'

export function Settings() {
  const me = useApiQuery('GET /api/me', {})
  const { review, stock } = useBadgeCounts()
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
          <Link className="lrow" to="/contribution-amounts">
            <span className="mi"><Icon name="cash" />負担額</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/recurring">
            <span className="mi"><Icon name="repeat" />繰り返し入力</span>
            <span className="sub">›</span>
          </Link>
          <Link className="lrow" to="/stock">
            <span className="mi"><Icon name="box" />在庫</span>
            {/* 在庫アラートの数(下のタブから在庫を外したので、こことホームに出す。基盤 §2.2) */}
            <span className="sub">{stock > 0 && <b className="cnt num" aria-label={`在庫アラート ${stock} 件`}>{stock}</b>} ›</span>
          </Link>
        </section>
        <section className="panel" aria-labelledby="set-device">
          <h2 id="set-device"><span>この iPhone</span></h2>
          <div className="lrow">
            <span className="mi">ログイン中</span>
            <span className="sub">{me.data?.displayName ?? ''}</span>
          </div>
        </section>
      </div>
    </Screen>
  )
}
