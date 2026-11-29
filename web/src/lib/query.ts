// データ取得: TanStack Query。最後の応答を端末(IndexedDB)に残し、開いたら先にそれを出して裏で取り直す(基盤 §2.3)
// 残し方は TanStack Query の公式の「Building A Persister」(idb-keyval)の形
import { defaultShouldDehydrateQuery, QueryClient, useQuery, type DefaultOptions, type Query, type QueryFilters, type UseQueryOptions } from '@tanstack/react-query'
import type { PersistedClient, Persister } from '@tanstack/react-query-persist-client'
import { del, get, set } from 'idb-keyval'
import { CONTRACT_VERSION } from '../../shared/contract-version'
import type { Params, Res } from '../../shared/contracts'
import { ApiError, createApi, pathOf, type GetKey } from './api'
import { currentMonth } from './format'
import { loginReloadUrl } from './login'
import { withTimeout } from './timeout'

/** 端末に残した応答を使う期間。gcTime はこれ以上にする(公式の注意: gcTime < maxAge だと早く捨てられる)。応答ごとの期間は persistable */
export const PERSIST_MAX_AGE = 30 * 24 * 60 * 60 * 1000

/** 端末に残した応答のバージョン。契約のバージョンと同じ値(契約の形の hash。応答の形が変われば値も変わり、端末に残った古い形の応答を捨てる。shared/contract-version.ts) */
export const CACHE_VERSION = CONTRACT_VERSION

export const api = createApi({
  fetch: (input, init) => fetch(input, init),
  storage: sessionStorage,
  // Service Worker を通さず網から読み、Access のログインへ(基盤 §2.3 の 1)
  reload: () => location.replace(loginReloadUrl(location.href)),
  // 表 K の K2・K7 で読み込み直した後: 端末に置いた画面を取り直させる(public/sw.js の message)
  onReloaded: () => navigator.serviceWorker?.controller?.postMessage('refresh-shell'),
})

export const queryDefaults = {
  queries: {
    // 開いている間は捨てない(Infinity)。30 日の数を入れると setTimeout の上限(約 24.8 日)を超えてすぐ発火し、
    // 開いた時に戻した応答が画面の付く前に捨てられて、毎回網の応答を待つことになる(query-core の timeoutManager の注意)。
    // 端末に残す量は persistable が期間で区切る
    gcTime: Infinity,
    // 残した応答を先に出し、画面を開くたびに裏で取り直す
    staleTime: 0,
    // 4xx(ログイン・入力の誤り)はやり直しても変わらない。通信の失敗と 5xx は 1 回だけやり直す
    retry: (count: number, error: Error) => count < 1 && !(error instanceof ApiError && error.status !== null && error.status < 500),
  },
} satisfies DefaultOptions

export const queryClient = new QueryClient({ defaultOptions: queryDefaults })

// 表 K のメンテナンスを K1 で抜けたら、全部の読みをやり直す(止めている間に読んだ応答は前の内容のまま)。K2〜K8 で消えたときはその行に任せる
let inMaintenance = false
api.onAuthState((s) => {
  if (inMaintenance && s === 'ok') void queryClient.invalidateQueries()
  inMaintenance = s === 'maintenance'
})

/** 端末に残す応答: 取るのに成功し、取ってから PERSIST_MAX_AGE 以内のもの(それより古い応答は残さず、残す量を区切る) */
export const persistable = (query: Query, now = Date.now()) =>
  defaultShouldDehydrateQuery(query) && now - query.state.dataUpdatedAt <= PERSIST_MAX_AGE

/**
 * 端末の応答を戻すのを待つ上限。画面は戻し終えてから描く(AfterRestore)ので、IndexedDB が答えない・遅い端末でも
 * ここで打ち切って、戻さずに網から取る(前の版と同じ待ち方になる)。遅れて届いた応答は使わない。
 * 戻す途中の削除(期限切れ・版違いの応答を消す)も、戻し終えるまでの間なので同じ上限で打ち切る
 */
export const RESTORE_TIMEOUT_MS = 1500

/** 戻すのを打ち切った(IndexedDB が答えない・遅い)ら、この開いている間は端末に書かない。網の分だけで残した応答を上書きせず、終わらない書き込みも積まない */
let restoreTimedOut = false
const TIMED_OUT = Symbol('restore_timed_out')

export const persister = {
  persistClient: async (client: PersistedClient) => {
    if (!restoreTimedOut) await set('kakeibo-query', client)
  },
  restoreClient: async () => {
    const stored = await withTimeout<PersistedClient | undefined | typeof TIMED_OUT>(get<PersistedClient>('kakeibo-query'), RESTORE_TIMEOUT_MS, TIMED_OUT)
    if (stored !== TIMED_OUT) return stored
    restoreTimedOut = true
    console.error('restore_timeout')
    return undefined
  },
  removeClient: () => withTimeout(del('kakeibo-query'), RESTORE_TIMEOUT_MS, undefined),
} satisfies Persister

/** GET の口を 1 つ読む。問い合わせの鍵は作ったパス(pathOf。同じパスは同じ応答を共有する) */
export function useApiQuery<K extends GetKey>(key: K, params: Params<K>, options: Omit<UseQueryOptions<Res<K>>, 'queryKey' | 'queryFn'> = {}) {
  return useQuery({ ...options, queryKey: [pathOf(key, params)], queryFn: () => api.get(key, params) })
}

/**
 * 保存の後に読み直す。進行中の読み込み(保存より前に出た物)は取り消してから読み直す。
 * TanStack Query は、まだデータの無いクエリの読み直しを進行中の読み込みにまとめる(query.js の fetch)ので、
 * 取り消さないと保存の前の内容が出たままになる
 */
export async function refetchAfterSave(filters: QueryFilters) {
  await queryClient.cancelQueries(filters)
  await queryClient.invalidateQueries(filters)
  // 印(撮る・在庫・設定)は今月のホームの応答を読むだけ(開いた画面では取りに行かない = 1 画面 1 回)。
  // ホームを開いていない画面で保存したときも印が新しくなるよう、読み直す対象に入っていれば保存の後に 1 回だけ取る
  const params = { month: currentMonth() }
  const badge = [pathOf('GET /api/home', params)]
  const hit = queryClient.getQueryCache().findAll(filters).some((q) => q.queryKey[0] === badge[0])
  if (hit && !queryClient.getQueryCache().find({ queryKey: badge })?.isActive()) {
    await queryClient.fetchQuery({ queryKey: badge, queryFn: () => api.get('GET /api/home', params), staleTime: 0 }).catch(() => undefined)
  }
}
