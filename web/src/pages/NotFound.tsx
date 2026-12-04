// 無い URL の画面(古い通知・ブックマークから開いたとき。下のタブから移れる)。題に「(404)」を添える(2026-12-04 利用者「一応404がわかるようにカッコがきするのが、一般的なのかと思った」)。
// 何が起きたか・記録は消えていないこと・次にすることを、慌てない言葉で書く(同「一般人がパニックにならない程度に説明してあげる」)
import { Link } from 'react-router'
import { Screen, TopBar } from '../components/Shell'

export function NotFound() {
  return (
    <Screen label="ページが見つかりません" tabs top={<TopBar title="ページが見つかりません(404)" />}>
      <section className="panel nf" aria-label="説明">
        <p>開こうとした画面は、なくなったか、場所が変わったようです。古い通知やブックマークから開くと、この画面になることがあります。</p>
        <p>家計簿の記録はそのまま残っています。下のボタンか、下のタブから開き直してください。</p>
      </section>
      <Link className="pbtn" to="/">
        ホームを開く
      </Link>
    </Screen>
  )
}
