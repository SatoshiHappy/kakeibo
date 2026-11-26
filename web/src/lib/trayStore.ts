// 送る前の写真の並びを IndexedDB(idb-keyval)に置き、画面に配る。送る処理もここ(データと照合 §2.1 の前置き)
import { useSyncExternalStore } from 'react'
import { get, update } from 'idb-keyval'
import { shrinkToJpeg } from './photo'
import type { Body } from '../../shared/contracts'
import { formBody } from '../../shared/form'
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

/**
 * 並びの 1 枚の印(写真の中身を除く)。並びを変える操作は、この形の並びを受けて新しい並びを返す関数(Change)にする。
 * 端末に書くときは、端末に今ある並びを読み直して同じ関数を当て、1 つの取引で書く(同じアプリの別の窓が足した写真を上書きしない)
 */
type Entry = Omit<TrayPhoto, 'blob'>
type Change = (photos: Entry[]) => Entry[]

// 端末に置いた並び(最後に読んだ・書いた形)と、まだ端末に書けていない変更(出た順)。
// 画面に配る並び = 置いた並びに、書けていない変更を順に当てたもの(書けなかった変更は、次の書き込みで一緒に書く)
let base: Entry[] = []
let unsaved: Change[] = []
// 写真の中身。表示と送信は Blob、端末に置くのはバイト列(まだ置いていない写真だけ手元に持つ)
const blobs = new Map<string, Blob>()
const fresh = new Map<string, ArrayBuffer>()
// 書き込み・読み直しは出た順に 1 つずつ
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
function normalize(photos: Entry[]): Entry[] {
  return photos.map((p, i) => (p.cont && (i === 0 || photos[i - 1]!.queued !== p.queued) ? { ...p, cont: false } : p))
}

const apply = (photos: Entry[], changes: Change[]) => changes.reduce((ps, ch) => normalize(ch(ps)), normalize(photos))

/** 置いた並びに書けていない変更を当てて画面に配り、並びから外れた写真の中身と URL を放す */
function show() {
  const entries = apply(base, unsaved)
  const live = new Set(entries.map((p) => p.id))
  for (const [id, u] of urls) {
    if (live.has(id)) continue
    URL.revokeObjectURL(u)
    urls.delete(id)
  }
  for (const id of blobs.keys()) if (!live.has(id)) blobs.delete(id)
  for (const id of fresh.keys()) if (!live.has(id)) fresh.delete(id)
  publish(entries.map((e) => ({ ...e, blob: blobs.get(e.id)! })))
}

/** 端末に置く形。Blob のままだと WebKit の使い捨ての環境(プライベートの閲覧など)で IndexedDB に入らないので、バイト列にする */
type StoredPhoto = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }
// queued の無い形は送信待ちの前の版で置いたもの = 送る前の写真
const entryOf = (p: StoredPhoto): Entry => ({ id: p.id, cont: p.cont, queued: p.queued ?? false, rejected: p.rejected })

/** 端末から読んだ並びを、置いた並びにする(別の窓が足した写真の中身もここで持つ) */
function settle(stored: StoredPhoto[]) {
  base = stored.map(entryOf)
  for (const p of stored) {
    if (!blobs.has(p.id)) blobs.set(p.id, new Blob([p.jpeg], { type: 'image/jpeg' }))
    fresh.delete(p.id)
  }
}

/** 書けていない変更を、端末に今ある並びに当てて 1 つの取引で書く(読み直しと書き込みの間に別の窓が書けない) */
async function persist() {
  if (unsaved.length === 0) return // 前の書き込みが一緒に書いた
  let included = 0
  let result: StoredPhoto[] = []
  await update<StoredPhoto[]>(KEY, (old) => {
    included = unsaved.length
    const jpegs = new Map((old ?? []).map((p) => [p.id, p.jpeg]))
    result = apply((old ?? []).map(entryOf), unsaved).flatMap((e) => {
      const jpeg = jpegs.get(e.id) ?? fresh.get(e.id)
      // 中身の無い写真は並びに書かない(書くと次に開いた時に画像でないものを送る)。取引は断らない(断るとこの窓の後の変更が全部書けなくなる)
      if (!jpeg) {
        console.error('tray_photo_without_data', e.id)
        return []
      }
      return [{ id: e.id, jpeg, cont: e.cont, queued: e.queued, rejected: e.rejected }]
    })
    return result
  })
  unsaved = unsaved.slice(included)
  settle(result)
  show()
}

/** 並びを変える。画面にはすぐ配り、端末への書き込みの終わり(失敗はこの呼び出しに返し、次の書き込みは続ける)を返す */
function change(ch: Change) {
  unsaved.push(ch)
  show()
  const next = writing.then(persist)
  writing = next.catch(() => undefined)
  return next
}

/** 端末の並びを読み直す(書き込みと同じ順に並べ、読んだ後の書き込みを古い並びで消さない) */
function reload() {
  const next = writing.then(async () => {
    settle((await get<StoredPhoto[]>(KEY)) ?? [])
    show()
  })
  writing = next.catch(() => undefined)
  return next
}

let loading: Promise<void> | null = null
const load = () => (loading ??= reload())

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
    // 縮めた中身は、全部を縮め終えるまで手元に持つ(縮めている間に別の変更が画面に配ると、並びにまだ無い写真の中身は放されるため)
    const shrunk: { id: string; blob: Blob; jpeg: ArrayBuffer }[] = []
    for (const f of files) {
      const blob = await shrinkToJpeg(f)
      shrunk.push({ id: crypto.randomUUID(), blob, jpeg: await blob.arrayBuffer() })
    }
    // 中身を置いてから並びを変えるまでの間に await を挟まない(change が同じ流れで並びに入れて配る)
    for (const p of shrunk) {
      blobs.set(p.id, p.blob)
      fresh.set(p.id, p.jpeg)
    }
    await change((ps) => [...ps, ...shrunk.map((p) => ({ id: p.id, cont: false, queued: false }))])
  })()
  adding.add(work)
  void work.finally(() => adding.delete(work)).catch(() => undefined)
  return work
}

/** 1 枚のレシートの写真が上限を超えている(写真を消して続きがつながったときなど) */
export class TooManyPhotos extends Error {}

/** 送信待ちの写真は変えない(画面も押せなくする) */
// 端末に書くときも同じ条件で当てる(別の窓が送信待ちにした写真も変えない)
export const removePhoto = async (id: string) => {
  if (state.photos.some((p) => p.id === id && !p.queued)) await change((ps) => ps.filter((p) => p.id !== id || p.queued))
}
export const setContinued = async (id: string, cont: boolean) => {
  if (state.photos.some((p) => p.id === id && !p.queued)) await change((ps) => ps.map((p) => (p.id === id && !p.queued ? { ...p, cont } : p)))
}
/** 断られた知らせを閉じる(写真は並びに残る) */
export const dismissRejected = () => (hasRejected(state) ? change((ps) => ps.map((p) => ({ ...p, rejected: false }))) : Promise.resolve())

const refetchDrafts = () => refetchAfterSave({ predicate: (q) => q.queryKey[0] === pathOf('GET /api/receipts') || String(q.queryKey[0]).startsWith(pathOf('GET /api/home')) })

/**
 * レシートを送る。通信の失敗(応答の無い失敗)なら少し待って 1 回だけ送り直す: iOS のホーム画面のアプリは、裏から戻した直後の
 * 大きな送信が 1 回目だけ通信の失敗になることがある(2026-11-17 本番。送り直すと通る)。口は clientRequestId で同じ送信を
 * 1 件にまとめる(データと照合 §2.1)ので、1 回目が実は届いていても二重にならない
 */
async function postReceipt(form: Body<'POST /api/receipts'>): Promise<{ id: number }> {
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
  // 印を付けるのはこの窓に見えている写真だけ(別の窓が足した、利用者がまだ見ていない写真は送らない)
  const shown = new Set(state.photos.map((p) => p.id))
  await change((ps) => ps.map((p) => (shown.has(p.id) ? { ...p, queued: true, rejected: false } : p))).catch((e: unknown) => {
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
const save = (ch: Change) => void change(ch).catch((e: unknown) => console.error('tray_persist_failed', e))

/** 送っている途中なら、その送信の終わり(送り直しを含む)を待つ。きっかけにはならない */
export const idle = (): Promise<void> => running ?? Promise.resolve()

async function drain() {
  // 別の窓が送信待ちにした・送り終えた写真を見るため、送る前に端末の並びを読み直す
  await reload()
  for (;;) {
    const group = groupPhotos(state.photos).find((g) => g[0]!.queued)
    if (!group) return
    // 帯が出ている間(K3 = ログインを確かめられない・K8 = 新しい版を読み込めない)は送らない(また断られるだけの写真を網に流さない)。帯の押す所の読み込み直しの後に続きから送る
    const auth = api.authState()
    if (auth === 'login_failed' || auth === 'update_failed') {
      publish(state.photos)
      return
    }
    const form = formBody('POST /api/receipts', {
      clientRequestId: await requestIdOf(group),
      images: group.map((p, i) => new File([p.blob], `${i + 1}.jpg`, { type: 'image/jpeg' })),
    })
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
      save((ps) => ps.map((p) => (sent.has(p.id) ? { ...p, queued: false, rejected: true } : p)))
      continue
    }
    // D1
    lastFailure = null
    save((ps) => ps.filter((p) => !sent.has(p.id)))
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
