// 送る前の写真の並びを IndexedDB(idb-keyval)に置き、画面に配る。送る処理もここ(データと照合 §2.1 の前置き)
import { useSyncExternalStore } from 'react'
import { get, set } from 'idb-keyval'
import { shrinkToJpeg } from './photo'
import { ApiError, pathOf } from './api'
import { api, refetchAfterSave } from './query'
import { groupPhotos, MAX_PHOTOS_PER_RECEIPT, requestIdOf, type SendFailure, type TrayPhoto } from './tray'

const KEY = 'kakeibo-tray'

export type TrayState = {
  loaded: boolean
  photos: TrayPhoto[]
  /** 送信待ちのレシートを今送っている(送る処理が動いていて、送信待ちがある) */
  sending: boolean
  /** 止まった(表 D の D2・D3)最後の送信の失敗。原因の手がかりとして画面に出す。送れたら消す */
  lastFailure: SendFailure | null
}
let state: TrayState = { loaded: false, photos: [], sending: false, lastFailure: null }
let lastFailure: SendFailure | null = null
const listeners = new Set<() => void>()
// 書き込みは出た順に 1 つずつ(後の並びが先の並びに上書きされないように)
let writing: Promise<unknown> = Promise.resolve()

// 小さい写真の表示に使う URL。写真が並びから外れたら放す
const urls = new Map<string, string>()
export function photoUrl(p: TrayPhoto): string {
  let u = urls.get(p.id)
  if (!u) urls.set(p.id, (u = URL.createObjectURL(p.blob)))
  return u
}

/** 並びを画面に配る。送っているかは、送る処理が動いていて送信待ちがあることから導く(変わらなければ知らせない) */
function publish(photos: TrayPhoto[]) {
  const sending = running !== null && photos.some((p) => p.queued)
  if (state.loaded && state.photos === photos && state.sending === sending && state.lastFailure === lastFailure) return
  state = { loaded: true, photos, sending, lastFailure }
  listeners.forEach((l) => l())
}

/** 送信待ちが残っているのに送っていない(表 D の D2・D3 か、表に無い失敗で止まった) */
export const isStalled = (s: TrayState) => !s.sending && s.photos.some((p) => p.queued)
/** 断られて並びに戻った写真がある(表 D の D4) */
export const hasRejected = (s: TrayState) => s.photos.some((p) => p.rejected)

/**
 * 続きの印は、前の写真があって送信待ちかどうかが同じときだけ残す(groupPhotos が新しいレシートにする写真の印を消す)。
 * 残すと、前の写真が消えた・送り終わった・並びに戻った時に、利用者が付けていない続きが現れる
 */
function normalize(photos: TrayPhoto[]): TrayPhoto[] {
  return photos.map((p, i) => (p.cont && (i === 0 || photos[i - 1]!.queued !== p.queued) ? { ...p, cont: false } : p))
}

function update(given: TrayPhoto[]) {
  const photos = normalize(given)
  const live = new Set(photos.map((p) => p.id))
  for (const [id, u] of urls) {
    if (live.has(id)) continue
    URL.revokeObjectURL(u)
    urls.delete(id)
  }
  publish(photos)
  // 失敗はこの呼び出しに返し、次の書き込みは続ける
  const next = writing.then(() => persist(photos))
  writing = next.catch(() => undefined)
  return next
}

/** 端末に置く形。Blob のままだと WebKit の使い捨ての環境(プライベートの閲覧など)で IndexedDB に入らないので、バイト列にする */
type StoredPhoto = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }

async function persist(photos: TrayPhoto[]) {
  const stored: StoredPhoto[] = await Promise.all(photos.map(async (p) => ({ id: p.id, jpeg: await p.blob.arrayBuffer(), cont: p.cont, queued: p.queued, rejected: p.rejected })))
  await set(KEY, stored)
}

let loading: Promise<void> | null = null
function load() {
  loading ??= get<StoredPhoto[]>(KEY).then((stored) => {
    // queued の無い形は送信待ちの前の版で置いたもの = 送る前の写真
    publish((stored ?? []).map((p) => ({ id: p.id, blob: new Blob([p.jpeg], { type: 'image/jpeg' }), cont: p.cont, queued: p.queued ?? false, rejected: p.rejected })))
  })
  return loading
}

function subscribe(l: () => void) {
  listeners.add(l)
  void load()
  return () => void listeners.delete(l)
}

/** 今の並びと送信の印 */
export const trayState = (): TrayState => state

export function useTray(): TrayState {
  return useSyncExternalStore(subscribe, trayState)
}

// 縮めている途中の写真。401 の再読み込みの前に、縮め終えて端末に書き終わるのを待つ(基盤 §3.2・表 K の K2)
const adding = new Set<Promise<void>>()
api.registerDraftSaver(async () => {
  await Promise.allSettled([...adding])
  await writing
})

/** 撮った・選んだ写真を縮めて並びの末尾に足す */
export function addPhotos(files: File[]): Promise<void> {
  const work = (async () => {
    await load()
    const added: TrayPhoto[] = []
    for (const f of files) added.push({ id: crypto.randomUUID(), blob: await shrinkToJpeg(f), cont: false, queued: false })
    await update([...state.photos, ...added])
  })()
  adding.add(work)
  void work.finally(() => adding.delete(work)).catch(() => undefined)
  return work
}

/** 1 枚のレシートの写真が上限を超えている(写真を消して続きがつながったときなど) */
export class TooManyPhotos extends Error {}

/** 送信待ちの写真は変えない(画面も押せなくする) */
const editable = (id: string) => state.photos.some((p) => p.id === id && !p.queued)
export const removePhoto = async (id: string) => {
  if (editable(id)) await update(state.photos.filter((p) => p.id !== id))
}
export const setContinued = async (id: string, cont: boolean) => {
  if (editable(id)) await update(state.photos.map((p) => (p.id === id ? { ...p, cont } : p)))
}
/** 断られた知らせを閉じる(写真は並びに残る) */
export const dismissRejected = () => (hasRejected(state) ? update(state.photos.map((p) => ({ ...p, rejected: false }))) : Promise.resolve())

const refetchDrafts = () => refetchAfterSave({ predicate: (q) => q.queryKey[0] === pathOf('GET /api/receipts') || String(q.queryKey[0]).startsWith(pathOf('GET /api/home')) })

/**
 * レシートを送る。通信の失敗(応答の無い失敗)なら少し待って 1 回だけ送り直す: iOS のホーム画面のアプリは、裏から戻した直後の
 * 大きな送信が 1 回目だけ通信の失敗になることがある(2026-11-17 本番。送り直すと通る)。口は clientRequestId で同じ送信を
 * 1 件にまとめる(データと照合 §2.1)ので、1 回目が実は届いていても二重にならない
 */
async function postReceipt(form: FormData): Promise<{ id: number }> {
  try {
    return await api.request('POST /api/receipts', {}, form)
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== null) throw e
    await new Promise((r) => setTimeout(r, RETRY_MS))
    return api.request('POST /api/receipts', {}, form)
  }
}
const RETRY_MS = 800

/**
 * 「送る」: 並びの送る前の写真に送信待ちの印を付け、裏で送り始める(送り終わりは待たない。データと照合 §2.1)。
 * 送る前の写真のレシートが上限を超えていれば、印を付けずに投げる
 */
export async function sendTray() {
  await load()
  if (groupPhotos(state.photos).some((g) => !g[0]!.queued && g.length > MAX_PHOTOS_PER_RECEIPT)) throw new TooManyPhotos()
  // 先に送る処理を動かしてから印を付ける(印を付けた時から「送っています」になる。送る処理は次の段で並びを読む)。
  // 端末に書けなくても手元の並びから送り、書けなかったことは呼び手に返す
  void resumeSending()
  await update(state.photos.map((p) => ({ ...p, queued: true, rejected: false }))).catch((e: unknown) => {
    throw new NotSaved('tray_persist_failed', { cause: e })
  })
}

/** 送信待ちの印を端末に書けなかった(送るのは手元の並びから続く) */
export class NotSaved extends Error {}

let running: Promise<void> | null = null
// 送っている途中に来たきっかけ(通信が戻ったなど)。終わり際に来ても取りこぼさないように、終わった後にもう 1 回回す
let again = false

/** 送信待ちのレシートを 1 枚ずつ送る(表 D)。送っている途中なら、その送信(きっかけの分の回し直しを含む)の終わりを返す */
export function resumeSending(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    do {
      again = false
      // 表 D に無い失敗(送る形を作れないなど)。送信待ちは残して止め、次のきっかけでやり直す
      await drain().catch((e: unknown) => console.error('receipt_send_failed', e))
    } while (again)
  })().finally(() => {
    running = null
    // 読み込みに失敗したままなら、空の並びを配らない(読み込めていない = loaded が false のまま)
    if (state.loaded) publish(state.photos)
    // 回し直しの判定の後、ここまでの間に来たきっかけ
    if (again) {
      again = false
      void resumeSending()
    }
  })
  if (state.loaded) publish(state.photos)
  return running
}

/** 端末への書き込みの失敗で送るのを止めない(並びは手元にあり、次に開いた時の送り直しは口が 1 件にまとめる) */
const save = (photos: TrayPhoto[]) => void update(photos).catch((e: unknown) => console.error('tray_persist_failed', e))

/** 送っている途中なら、その送信の終わり(送り直しを含む)を待つ。きっかけにはならない */
export const idle = (): Promise<void> => running ?? Promise.resolve()

async function drain() {
  await load()
  for (;;) {
    const group = groupPhotos(state.photos).find((g) => g[0]!.queued)
    if (!group) return
    // 帯が出ている間(K3 = ログインを確かめられない・K8 = 新しい版を読み込めない)は送らない(また断られるだけの写真を網に流さない)。帯の押す所の読み込み直しの後に続きから送る
    const auth = api.authState()
    if (auth === 'login_failed' || auth === 'update_failed') {
      publish(state.photos)
      return
    }
    const form = new FormData()
    form.set('clientRequestId', await requestIdOf(group))
    group.forEach((p, i) => form.append('images', new File([p.blob], `${i + 1}.jpg`, { type: 'image/jpeg' })))
    const sent = new Set(group.map((p) => p.id))
    let id: number
    const started = Date.now()
    try {
      ;({ id } = await postReceipt(form))
    } catch (e) {
      if (!(e instanceof ApiError)) throw e
      // D2・D3・D5: 送信待ちのまま止める(D5 = 口の版が違う。表 K の K7 の読み込み直しに任せる)
      if (e.status === null || e.status === 401 || e.code === 'contract_mismatch') {
        const message = e.cause instanceof Error ? `${e.cause.name}: ${e.cause.message}` : ''
        lastFailure = { status: e.status, code: e.code, message, ms: Date.now() - started, bytes: group.reduce((n, p) => n + p.blob.size, 0) }
        console.error('receipt_send_stalled', lastFailure)
        publish(state.photos)
        return
      }
      // D4: そのレシートを並びに戻して、次のレシートへ
      console.error('receipt_rejected', e.status, e.code)
      save(state.photos.map((p) => (sent.has(p.id) ? { ...p, queued: false, rejected: true } : p)))
      continue
    }
    // D1
    lastFailure = null
    save(state.photos.filter((p) => !sent.has(p.id)))
    void refetchDrafts()
    // 読み取りは裏で進める。失敗は口が下書きに残し(表 R)、一覧に「読めなかった」と出る
    api
      .request('POST /api/receipts/:id/read', { id })
      .catch((e: unknown) => console.error('receipt_read_failed', id, e))
      .finally(() => void refetchDrafts())
  }
}

/** アプリを開いた時に 1 回呼ぶ: 送信待ちが残っていれば送り、通信が戻った・アプリが前に出た時にも続きを送る(データと照合 §2.1) */
export function startSender(win: Pick<Window, 'addEventListener'> = window, doc: Pick<Document, 'addEventListener' | 'visibilityState'> = document) {
  win.addEventListener('online', () => void resumeSending())
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') void resumeSending()
  })
  void resumeSending()
}
