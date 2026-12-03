// 無い URL の画面(古い通知・ブックマークから開いたとき。下のタブから移れる)
import { Screen, TopBar } from '../components/Shell'

export function NotFound() {
  return (
    <Screen label="見つかりません" tabs top={<TopBar title="見つかりません" />}>
      <p className="note">この画面はありません。下のタブから開き直してください。</p>
    </Screen>
  )
}
