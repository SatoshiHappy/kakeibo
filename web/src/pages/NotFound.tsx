// 無い URL の画面(古い通知・ブックマークから開いたとき。下のタブから移れる)。題に「(404)」を添える(2026-12-04 利用者「一応404がわかるようにカッコがきするのが、一般的なのかと思った」)
import { Screen, TopBar } from '../components/Shell'

export function NotFound() {
  return (
    <Screen label="見つかりません" tabs top={<TopBar title="見つかりません(404)" />}>
      <p className="note">この画面はありません。下のタブから開き直してください。</p>
    </Screen>
  )
}
