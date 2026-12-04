// 画面の外枠: 上の帯・中身・下のタブ(基盤 §2.1・§2.2)
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { addMonths } from '../../shared/dates'
import { Link, NavLink } from 'react-router'
import { monthLabel } from '../lib/format'
import { useBadgeCounts } from '../lib/home'
import { ApiError } from '../lib/api'
import { api } from '../lib/query'
import { hasRejected, isStalled, useTray } from '../lib/trayStore'
import { tabOpensCamera } from '../lib/tray'
import { openCamera } from '../lib/camera'
import { Icon, type IconName } from './Icon'
import type { MonthNav } from './useMonthParam'
import { useMonthSwipe } from './useMonthSwipe'

// 5 つ目の「設定」に、たまに使う機能と設定をしまう(基盤 §2.2。2026-11-17 ユーザーがモックの案 10 を採用。在庫は 2026-11-25 に設定へ移し、振込を置いた。在庫は 2026-12-03 に消した = ToDo で代わる)
// 「撮る」は押すとすぐカメラを開き、撮る画面へ移る(lib/camera.ts。閉じれば撮る画面 = 下書き・手入力・写真から選ぶがある)。下書きや送れていないレシートがあれば、カメラを開かずに撮る画面へ(表 CM)
const TABS: { to: string; icon: IconName; label: string; camera?: true }[] = [
  { to: '/', icon: 'home', label: 'ホーム' },
  { to: '/capture', icon: 'camera', label: '撮る', camera: true },
  { to: '/list', icon: 'list', label: '一覧' },
  { to: '/contributions', icon: 'yen', label: '振込' },
  { to: '/settings', icon: 'gear', label: '設定' },
]

/** 数の印。0 なら出さない。読み上げは label で数を言う */
function Badge({ n, label }: { n: number; label: string }) {
  if (n <= 0) return null
  return (
    <span className="badge num" aria-label={`${label} ${n} 件`}>
      {n}
    </span>
  )
}

export function TabBar() {
  const counts = useBadgeCounts()
  const badge: Record<string, { n: number; label: string }> = {
    '/capture': { n: counts.draft, label: '下書き' },
    '/settings': { n: counts.review, label: '要確認' },
  }
  const tray = useTray()
  // 「撮る」の数の印の代わりに、送っている間は回る印、撮る画面を見ないと分からない止まり(表 D の D2・D3・D4)は「!」(データと照合 §2.1)
  const needsLook = isStalled(tray) || hasRejected(tray)
  const openCameraOnTab = tabOpensCamera(counts.draft, needsLook)
  const captureMark = tray.sending ? (
    <progress className="spinner" aria-label="レシートを送っています" />
  ) : needsLook ? (
    <span className="badge" aria-label="送れていないレシートがあります">
      !
    </span>
  ) : null
  return (
    <nav className="tabbar" aria-label="画面の切り替え">
      {TABS.map((t) => {
        const b = badge[t.to]
        return (
          // NavLink は今いる画面に aria-current="page" を付ける
          <NavLink key={t.to} to={t.to} end={t.to === '/'} onClick={t.camera && openCameraOnTab ? openCamera : undefined}>
            <Icon name={t.icon} size={22} />
            <span>{t.label}</span>
            {(t.to === '/capture' && captureMark) || (b && <Badge {...b} />)}
          </NavLink>
        )
      })}
    </nav>
  )
}

/** 左上の戻る。下のタブの画面には置かない(タブで行き来する) */
export type TopBarLeft = { to: string; label: string }

export function TopBar({ title, left, right }: { title: ReactNode; left?: TopBarLeft; right?: ReactNode }) {
  return (
    <header className="bar-top">
      {left && (
        <Link className="iconbtn" to={left.to} aria-label={left.label}>
          <Icon name="back" />
        </Link>
      )}
      <h1>{title}</h1>
      {right}
    </header>
  )
}

/**
 * 題のバーの下に置く月の切り替え(設定の値を月ごとに直す画面 = 予算・負担額)。移る前に入力欄を離れさせ(iPhone の Safari は押してもフォーカスが動かない)、
 * 入れかけの額をその月で保存する。fields の中に読めない値(readable が偽)の入力欄が残っていれば移らず、その欄にフォーカスを移して onUnreadable で知らせる
 * (値と誤りをその月の画面に残す。誤りを閉じた後に押しても、なぜ移らないかが分かるように)
 */
export function MonthSwitch({
  nav,
  fields,
  readable,
  onUnreadable,
}: {
  nav: MonthNav
  fields: RefObject<HTMLElement | null>
  readable: (value: string) => boolean
  onUnreadable: (input: HTMLInputElement) => void
}) {
  const { month, latest } = nav
  const go = (m: string) => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    const bad = [...(fields.current?.querySelectorAll('input') ?? [])].find((i) => !readable(i.value))
    if (!bad) return nav.go(m)
    bad.focus()
    onUnreadable(bad)
  }
  return (
    <div className="monthsw">
      <MonthArrows month={month} latest={latest} go={go}>
        <b>{monthLabel(month)}</b>
      </MonthArrows>
    </div>
  )
}

/** 月の ‹ と ›(どの画面も同じ形)。› は進める最後の月(latest)で止まる。children は ‹ と › の間に並ぶ */
export function MonthArrows({ month, latest, go, children }: Pick<MonthNav, 'month' | 'latest' | 'go'> & { children: ReactNode }) {
  return (
    <>
      <button className="iconbtn" type="button" aria-label="前の月" onClick={() => go(addMonths(month, -1))}>
        <Icon name="back" />
      </button>
      {children}
      <button className="iconbtn" type="button" aria-label="次の月" disabled={month >= latest} onClick={() => go(addMonths(month, 1))}>
        <Icon name="next" />
      </button>
    </>
  )
}

/** 月を 1 か月ずつ送る上の帯。‹ と › は両端で、› は進める最後の月(nav.latest。ふつうは今月)で止まる。題と aside は ‹ と › の間に並ぶ(aside は › の手前)。
 *  layout = 題の形(center = 1 行で真ん中・twoLine = 左に寄せた 2 段) */
export function MonthBar({ nav, title, layout, aside }: { nav: MonthNav; title: ReactNode; layout: 'center' | 'twoLine'; aside?: ReactNode }) {
  return (
    <header className="bar-top">
      <MonthArrows {...nav}>
        <h1 className={layout === 'center' ? 'center' : 'mhead'}>{title}</h1>
        {aside}
      </MonthArrows>
    </header>
  )
}

const subscribeAuth = (cb: () => void) => {
  const off = api.onAuthState(cb)
  return () => void off()
}

/** 表 K の K3・K4・K8: 前の内容のまま、理由と押す所を出す */
function AuthBar() {
  const state = useSyncExternalStore(subscribeAuth, api.authState)
  if (state === 'not_registered')
    return (
      <div className="authbar" role="alert">
        <span>このメールはまだ家計簿の利用者に登録されていません。登録した家族に、利用者を足してもらってください。</span>
      </div>
    )
  if (state === 'update_failed')
    return (
      <div className="authbar" role="alert">
        <span>新しい版を読み込めません。表示は前の内容です。</span>
        <button className="textbtn" type="button" onClick={() => void api.reloadForUpdate()}>
          読み込み直す
        </button>
      </div>
    )
  if (state !== 'login_failed') return null
  return (
    <div className="authbar" role="alert">
      <span>ログインを確かめられません。表示は前の内容です。</span>
      <button className="textbtn" type="button" onClick={() => void api.relogin()}>
        ログインし直す
      </button>
    </div>
  )
}

/** メンテナンスの小窓の絵: アプリのアイコンのがま口が、目を閉じて眠る(上に z が浮かぶ) */
function SleepingPurse() {
  const body = 'M44 94Q90 40 136 94C178 104 180 162 122 162H58C0 162 2 104 44 94Z'
  const clasp = 'M44 106V94Q90 40 136 94V106'
  return (
    <svg className="mt-purse" viewBox="0 0 180 180" aria-hidden="true">
      <ellipse className="mt-shadow" cx="90" cy="168" rx="52" ry="7" />
      <g className="mt-body">
        <path d={body} transform="translate(0 7)" fill="var(--fg)" opacity=".35" />
        <path d={body} fill="var(--primary)" />
        <path d={clasp} fill="none" stroke="var(--soft)" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
        <path d={clasp} fill="none" stroke="var(--bg)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="44" cy="108" r="5" fill="var(--bg)" stroke="var(--soft)" strokeWidth="3" />
        <circle cx="136" cy="108" r="5" fill="var(--bg)" stroke="var(--soft)" strokeWidth="3" />
        <path d="M86 67L81 58M94 67L99 58" stroke="var(--soft)" strokeWidth="5" strokeLinecap="round" />
        <circle cx="80" cy="54" r="9" fill="var(--bg)" stroke="var(--soft)" strokeWidth="4" />
        <circle cx="100" cy="54" r="9" fill="var(--bg)" stroke="var(--soft)" strokeWidth="4" />
        <ellipse cx="58" cy="132" rx="10" ry="6" fill="var(--party-sky3)" opacity=".55" />
        <ellipse cx="122" cy="132" rx="10" ry="6" fill="var(--party-sky3)" opacity=".55" />
        <path d="M66 121Q74 128 82 121M98 121Q106 128 114 121" fill="none" stroke="var(--bg)" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M84 140Q90 144 96 140" fill="none" stroke="var(--bg)" strokeWidth="4" strokeLinecap="round" />
      </g>
      <text className="mt-z mt-z1" x="140" y="62">
        z
      </text>
      <text className="mt-z mt-z2" x="152" y="44">
        z
      </text>
      <text className="mt-z mt-z3" x="164" y="26">
        Z
      </text>
    </svg>
  )
}

/** メンテナンスの間に、抜けたかを確かめる間(表 K のメンテナンス) */
export const MAINTENANCE_CHECK_MS = 30_000

/**
 * 表 K のメンテナンス: 全画面の小窓(showModal)で中身を覆う。中身は Screen が inert にする(開いていた小窓・後から開いた小窓も操作できない)。
 * 文は開いた後に差し込む(role=alert の読み上げは、見えている所に差し込んだ時に起きる。開くのは描く前 = layout effect)。利用者は閉じられない: cancel を止め
 * (Safari は closedby を持たない)、それでも閉じたらメンテナンスの間は開き直して文を差し込み直す。開いている間は間をおいて口を呼び、K1 が来たら(api が状態を ok にして)閉じる
 */
function MaintenanceDialog({ open }: { open: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  /** 開いた回(文を差し込み直す鍵。開くたびに進むので、次に開いた時も開いた後に差し込み直す)。0 = まだ開いていない */
  const [shown, setShown] = useState(0)
  const reopen = () => {
    ref.current?.showModal()
    setShown((n) => n + 1)
  }
  useLayoutEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) reopen()
    if (!open && d.open) d.close()
  }, [open])
  useEffect(() => {
    if (!open) return
    // 状態は表 K の行が写す(K1 で抜ける・K9 のまま・K2 で再読み込み)。状態の変わらない誤り(K5・K6)は記録だけして次の回を待つ
    const check = () =>
      api.get('GET /api/me', {}).catch((e: unknown) => console.warn('maintenance_check_failed', e instanceof ApiError ? e.code : 'unknown'))
    const timer = setInterval(() => void check(), MAINTENANCE_CHECK_MS)
    return () => clearInterval(timer)
  }, [open])
  return (
    <dialog
      ref={ref}
      className="maintenance"
      aria-labelledby={titleId}
      {...({ closedby: 'none' } as object)}
      onCancel={(e) => e.preventDefault()}
      onClose={() => {
        // 閉じられた(cancel を止められない Escape など)。開き直した後に届いた古い close では開き直さない
        if (api.authState() === 'maintenance' && !ref.current?.open) reopen()
      }}
    >
      <div className="mt-sky" />
      {open && shown > 0 && (
        // 眠るがま口と一言(2026-12-04 利用者がモック https://claude.ai/artifact/HdXT2oxRqRQfuCj8EBG2eQ を承認)
        <div key={shown} className="mt-box" role="alert">
          <SleepingPurse />
          <h1 id={titleId}>ただいまメンテナンス中</h1>
          <p>ちょっとお休みして、手入れをしています。</p>
          <p className="mt-sub">終わったら、自動でもとの画面にもどります。</p>
          <span className="mt-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>
      )}
    </dialog>
  )
}

/** 1 画面の形。tabs = 下のタブを出すか(戻る画面には出さない) */
/** swipe = 月を送る画面の月(渡すと、中身を左右にはらって前後の月へ送れる = 見た目.md の表 MW) */
export function Screen({ label, top, tabs, swipe, children }: { label: string; top: ReactNode; tabs: boolean; swipe?: MonthNav; children: ReactNode }) {
  const swipeRef = useMonthSwipe(swipe)
  // 画面を描いた印(index.html の守り = 基盤 表 BF。印が無いまま 6 秒たつと、開き直す道を出す)
  useEffect(() => {
    document.documentElement.setAttribute('data-drawn', '')
  }, [])
  // メンテナンスの間は小窓で覆い、中身を inert にする(中身は外さない = 入力の途中の値は残る。表 K のメンテナンス)
  const maintenance = useSyncExternalStore(subscribeAuth, api.authState) === 'maintenance'
  return (
    <>
      <MaintenanceDialog open={maintenance} />
      <section className="screen" aria-label={label} inert={maintenance}>
        {top}
        <AuthBar />
        <main ref={swipeRef} className={swipe ? 'swipe-month' : undefined}>
          {children}
        </main>
        {tabs && <TabBar />}
      </section>
    </>
  )
}
