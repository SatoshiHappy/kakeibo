// 画面の行き先(React Router のデータの無い使い方。データ取得は TanStack Query だけ = web/CLAUDE.md)
import { createBrowserRouter } from 'react-router'
import { Capture } from './pages/Capture'
import { EditExpenseForm, NewExpenseForm, ReceiptForm } from './pages/ExpenseForm'
import { Home } from './pages/Home'
import { Import } from './pages/Import'
import { ItemCategories } from './pages/ItemCategories'
import { List } from './pages/List'
import { RecurringPage } from './pages/Recurring'
import { NotFound } from './pages/NotFound'
import { ScreenError } from './pages/ScreenError'
import { Prefs } from './pages/Prefs'
import { Review } from './pages/Review'
import { Settings } from './pages/Settings'
import { ContributionAmounts } from './pages/ContributionAmounts'
import { Contributions } from './pages/Contributions'
import { Totals } from './pages/Totals'
import { Trend } from './pages/Trend'

/** 画面の行き先。読み込んだ時の URL で作られるので、URL を書き換える処理(main.tsx)の後に呼ぶ */
export const createRouter = () =>
  createBrowserRouter([
    // 画面の部品が描く途中に投げた誤りは、全部の画面で同じ誤りの画面が受ける(基盤 表 BF の BF4)
    {
      errorElement: <ScreenError />,
      children: [
        // 下のタブ(ホーム・撮る・一覧・振込・設定)
        { path: '/', element: <Home /> },
        { path: '/capture', element: <Capture /> },
        { path: '/list', element: <List /> },
        { path: '/contributions', element: <Contributions /> },
        // 撮る画面から
        { path: '/receipts/:id', element: <ReceiptForm /> },
        { path: '/expenses/new', element: <NewExpenseForm /> },
        // 一覧から
        { path: '/expenses/:id', element: <EditExpenseForm /> },
        { path: '/settings', element: <Settings /> },
        // 設定から
        { path: '/recurring', element: <RecurringPage /> },
        { path: '/review', element: <Review /> },
        { path: '/trend', element: <Trend /> },
        { path: '/totals', element: <Totals /> },
        { path: '/import', element: <Import /> },
        { path: '/prefs', element: <Prefs /> },
        { path: '/item-categories', element: <ItemCategories /> },
        { path: '/contribution-amounts', element: <ContributionAmounts /> },
        { path: '*', element: <NotFound /> },
      ],
    },
])
