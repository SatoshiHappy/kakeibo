// 画面の API 呼び出しは全部ここを通す。正本: docs/設計/基盤.md §3.2・表 K
// 依存(fetch・sessionStorage・再読み込み)は差し替えられる形にして、表 K の各行を単体テストで通す
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, SCREEN_MARK, SCREEN_MARK_HEADER, WRITES_FROZEN_HEADER } from '../../shared/contract-version'
import type { Body, ContractKey, Params, Res } from '../../shared/contracts'
import { withTimeout } from './timeout'

/** 下書きの保存を待つ上限(表 K の K2)。端末の置き場(IndexedDB)が答えなくても、ログインには進む */
export const DRAFT_SAVE_TIMEOUT_MS = 5000

/** 表 K の「ログインの印」「版の印」(その理由で再読み込みした印)。タブごとの sessionStorage に置く */
export const RELOAD_FLAG = 'kakeibo:reloaded-for-login'
export const UPDATE_FLAG = 'kakeibo:reloaded-for-update'

export class ApiError extends Error {
  /** 通信の失敗(K6)なら null */
  readonly status: number | null
  /** 応答の `error`、無ければ `http_<status>` */
  readonly code: string
  /** 応答の体(`check` など理由の細目。読めなければ null) */
  readonly body: Record<string, unknown> | null
  /** cause = 通信の失敗(K6)のときの、ブラウザが投げた元の誤り(原因の手がかり) */
  constructor(status: number | null, code: string, body: Record<string, unknown> | null = null, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause })
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

/** 画面の上の帯か再読み込みが扱う誤り(K2・K3・K4 の利用者の表に無い・K7・K8)。押し直しても直らないので、保存の誤りは BAR_ERROR_TEXT にする */
export const shownInBar = (e: unknown) =>
  e instanceof ApiError && (e.code === 'unauthenticated' || e.code === 'contract_mismatch' || (e.code === 'forbidden' && e.body?.error === 'forbidden'))
export const BAR_ERROR_TEXT = '保存できませんでした。画面の上の知らせのとおりにしてください。'

/** login_failed = K3(ログインを確かめられない)・not_registered = K4(利用者の表に無い)・update_failed = K8(新しい版を読み込めない)・maintenance = K9・K10(口が書き込みを止めている) */
export type AuthState = 'ok' | 'login_failed' | 'not_registered' | 'update_failed' | 'maintenance'

export type ApiDeps = {
  fetch: (input: string, init: RequestInit) => Promise<Response>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  reload: () => void
  /** K2・K7 で読み込み直した後の最初の K1(端末に置いた画面を今の版に取り直させる) */
  onReloaded?: () => void
}

type RequestOptions = {
  method: string
  /** JSON の体。FormData を送るときは body を使う */
  json?: unknown
  body?: FormData
}

/** GET の口の鍵 */
export type GetKey = Extract<ContractKey, `GET ${string}`>

/** 呼ぶときの引数。params は要る値があるときだけ必須、体は契約に体があるときだけ渡す */
type ParamsArg<K extends ContractKey> = {} extends Params<K> ? [params?: Params<K>] : [params: Params<K>]
type RequestArgs<K extends ContractKey> = Body<K> extends undefined ? ParamsArg<K> : [params: Params<K>, body: Body<K>]

/**
 * 契約の鍵と params から要求のパスを作る。パスの中の値(:名前)を埋め、残りの値を問い合わせにする(params の並びのまま。undefined は付けない)。
 * 問い合わせの鍵(queryKey)にもこのパスを使う(同じ params の並びなら同じ鍵)
 */
export function pathOf(key: ContractKey, params: object = {}): string {
  const values = params as Record<string, unknown>
  const used = new Set<string>()
  const path = key.slice(key.indexOf(' ') + 1).replace(/:([a-zA-Z]+)/g, (_, name: string) => {
    used.add(name)
    const v = values[name]
    if (v === undefined || v === null) throw new Error(`pathOf: ${key} の ${name} が無い`)
    return encodeURIComponent(String(v))
  })
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(values)) if (!used.has(k) && v !== undefined) query.set(k, String(v))
  const qs = query.toString()
  return qs === '' ? path : `${path}?${qs}`
}

export function createApi(deps: ApiDeps) {
  const draftSavers = new Set<() => Promise<void>>()
  const listeners = new Set<(s: AuthState) => void>()
  let state: AuthState = 'ok'
  let reloading = false
  /** K1 を受けた回数。メンテナンスに入る途中(下書きを残す間)に K1 が来たら入らない */
  let k1Count = 0
  let enteringMaintenance = false

  const setState = (s: AuthState) => {
    if (s === state) return
    state = s
    for (const l of listeners) l(s)
  }

  /** 登録された下書きの保存を全部終える(終わらなければ打ち切る)。投げない */
  async function saveDrafts() {
    const results = await withTimeout(Promise.allSettled([...draftSavers].map((save) => save())), DRAFT_SAVE_TIMEOUT_MS, null)
    if (results === null) console.error('draft_save_timeout')
    for (const r of results ?? []) {
      // 下書きを残せなくてもログインには進む(残せなかったことは記録する)
      if (r.status === 'rejected') console.error('draft_save_failed', r.reason instanceof Error ? r.reason.name : 'unknown')
    }
  }

  /** 登録された下書きの保存を全部終えてから、flag の印を付けて再読み込みする(K2・K7 と、K3・K8 の押す所の共通の道) */
  async function saveDraftsAndReload(flag: typeof RELOAD_FLAG | typeof UPDATE_FLAG) {
    if (reloading) return // 同時に複数の 401・409 が来ても、再読み込みは 1 回だけ
    reloading = true
    await saveDrafts()
    deps.storage.setItem(flag, '1')
    deps.reload()
  }

  /** メンテナンスに入る(K9・K10): 下書きを残してから(画面は中身を出さなくなる)。投げない */
  async function enterMaintenance() {
    if (state === 'maintenance' || enteringMaintenance) return
    enteringMaintenance = true
    const at = k1Count
    await saveDrafts()
    enteringMaintenance = false
    if (k1Count === at) setState('maintenance')
  }

  async function send(path: string, opts: RequestOptions): Promise<unknown> {
    const headers: Record<string, string> = { [SCREEN_MARK_HEADER]: SCREEN_MARK, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION }
    if (opts.json !== undefined) headers['Content-Type'] = 'application/json'
    let res: Response
    try {
      res = await deps.fetch(path, {
        method: opts.method,
        headers,
        body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
        credentials: 'same-origin',
      })
    } catch (e) {
      throw new ApiError(null, 'offline', null, e) // K6
    }
    if (res.ok) {
      // K1・K9(K9 = 口が書き込みを止めている。応答は返す)
      const reloaded = deps.storage.getItem(RELOAD_FLAG) !== null || deps.storage.getItem(UPDATE_FLAG) !== null
      deps.storage.removeItem(RELOAD_FLAG)
      deps.storage.removeItem(UPDATE_FLAG)
      // K2・K7 で読み込み直した後(ログインの済んだ後)。Service Worker に端末の画面を取り直させる(次にふつうに開いたとき、置き場の古い版を出さない)
      if (reloaded) deps.onReloaded?.()
      if (res.headers.get(WRITES_FROZEN_HEADER) === '1') void enterMaintenance()
      else {
        k1Count += 1
        setState('ok')
      }
      return res.status === 204 ? undefined : await res.json()
    }
    if (res.status === 401) {
      if (deps.storage.getItem(RELOAD_FLAG) !== null) setState('login_failed') // K3
      else await saveDraftsAndReload(RELOAD_FLAG) // K2
      throw new ApiError(401, 'unauthenticated')
    }
    if (res.status === 403) {
      // K4: 利用者の表に無い人。画面の上に知らせる(どの画面でも同じ文。再読み込みしても変わらない)
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (body?.error === 'forbidden') setState('not_registered')
      throw new ApiError(403, 'forbidden', body)
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (res.status === 409 && body?.error === 'contract_mismatch') {
      if (deps.storage.getItem(UPDATE_FLAG) !== null) setState('update_failed') // K8
      else await saveDraftsAndReload(UPDATE_FLAG) // K7
      throw new ApiError(409, 'contract_mismatch', body)
    }
    if (res.status === 503 && body?.error === 'writes_frozen') {
      void enterMaintenance() // K10
      throw new ApiError(503, 'writes_frozen', body)
    }
    // K5
    throw new ApiError(res.status, typeof body?.error === 'string' ? body.error : `http_${res.status}`, body)
  }

  /** 口を呼ぶ(鍵 = 契約の「メソッド + パス」)。応答の型は契約から取る(画面は応答を検査しない。契約に通すのは結合テスト = 基盤 §8.4 の E2) */
  async function request<K extends ContractKey>(key: K, ...[params, body]: RequestArgs<K>): Promise<Res<K>> {
    const method = key.slice(0, key.indexOf(' '))
    const b = body as Body<K> | undefined
    const opts: RequestOptions = b instanceof FormData ? { method, body: b } : b === undefined ? { method } : { method, json: b }
    return (await send(pathOf(key, params ?? {}), opts)) as Res<K>
  }

  /** GET の口を読む(useApiQuery・refetchAfterSave の読み込みの関数。GET は体を持たないので、鍵が型の引数のままでも呼べる形にする) */
  async function get<K extends GetKey>(key: K, params: Params<K>): Promise<Res<K>> {
    return (await send(pathOf(key, params), { method: 'GET' })) as Res<K>
  }

  return {
    request,
    get,
    /** 入力中の画面が、401 で再読み込みする前に下書きを IndexedDB に残す関数を登録する。戻り値で外す */
    registerDraftSaver(save: () => Promise<void>) {
      draftSavers.add(save)
      return () => draftSavers.delete(save)
    },
    onAuthState(listener: (s: AuthState) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    authState: () => state,
    /** K3 の「ログインし直す」: K2 と同じく下書きを残してから、ログインの印を付けたまま再読み込みする(まだ通らなければ K3 に戻る = 押して 1 回だけ読み込む) */
    relogin: () => saveDraftsAndReload(RELOAD_FLAG),
    /** K8 の「読み込み直す」: K7 と同じく下書きを残してから、版の印を付けたまま再読み込みする(まだ違えば K8 に戻る) */
    reloadForUpdate: () => saveDraftsAndReload(UPDATE_FLAG),
  }
}

export type Api = ReturnType<typeof createApi>
