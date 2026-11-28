// 画面の月(URL の ?month)を読み書きするフック。月を送るバー(Shell の MonthBar・MonthSwitch)が受ける
import { useSearchParams } from 'react-router'
import { addMonths } from '../../shared/dates'
import { currentMonth, isMonth } from '../lib/format'

/** latest = 進める最後の月(ふつうは今月。先の月を入れる画面だけ先まで) */
export type MonthNav = { month: string; thisMonth: string; latest: string; go: (m: string) => void; params: URLSearchParams }

/**
 * URL の ?month の月。無い・形が違う・進める最後の月より先なら home(ふつうは今月)。
 * 進める最後の月 = latest があればそれ、無ければ今月の ahead か月後(ふつうは 0 = 今月)。
 * 月を移すときは ?month だけを書き換え(home なら消す)、ほかの値(一覧の ?filter など)は残す
 */
export function useMonthParam({ ahead = 0, home, latest: last }: { ahead?: number; home?: string; latest?: string } = {}): MonthNav {
  const [params, setParams] = useSearchParams()
  const thisMonth = currentMonth()
  const base = home ?? thisMonth
  const latest = last ?? addMonths(thisMonth, ahead)
  const raw = params.get('month')
  const month = isMonth(raw) && raw <= latest ? raw : base
  const go = (m: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (m === base) next.delete('month')
      else next.set('month', m)
      return next
    })
  return { month, thisMonth, latest, go, params }
}
