// 送信待ちのレシートを裏で送る(データと照合 §2.1・表 D)。口と端末の置き場を差し替えて、送った結果ごとの動作を確かめる
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { groupPhotos } from './tray'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }
let stored: Stored[] | undefined
/** true の間は端末への書き込みが失敗する(容量切れなど) */
let failWrites = false
let writeCount = 0
const writes = () => writeCount
/** true の間は端末からの読み込みが失敗する */
let failReads = false
vi.mock('idb-keyval', () => ({
  get: async () => {
    if (failReads) throw new Error('idb_unavailable')
    return stored
  },
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    writeCount++
    if (failWrites) throw new Error('quota')
    stored = fn(stored)
  },
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }))
const request = vi.fn()
const authState = vi.fn(() => 'ok')
/** 401 の読み込み直しの前に呼ばれる下書きの保存(trayStore が登録する) */
let draftSaver: () => Promise<void> = async () => undefined
/** 表 K の状態が変わったときの通知(startSender が登録する) */
const authListeners = new Set<(s: string) => void>()
const changeAuth = (s: string) => {
  authState.mockReturnValue(s)
  for (const l of authListeners) l(s)
}
vi.mock('./query', () => ({
  api: {
    registerDraftSaver: (f: () => Promise<void>) => {
      draftSaver = f
    },
    request: (...a: unknown[]) => request(...a),
    authState: () => authState(),
    onAuthState: (l: (s: string) => void) => {
      authListeners.add(l)
      return () => authListeners.delete(l)
    },
  },
  refetchAfterSave: vi.fn(async () => undefined),
}))

const store = await import('./trayStore')

/** 口の応答を 1 回ずつ決める。read の頼みはいつも成功 */
function respond(...results: ({ id: number } | ApiError)[]) {
  request.mockImplementation(async (path: string) => {
    if (path === 'POST /api/receipts/:id/read') return undefined
    const r = results.shift()
    if (!r) throw new Error('unexpected_post')
    if (r instanceof ApiError) throw r
    return r
  })
}
const posts = () => request.mock.calls.filter(([key]) => key === 'POST /api/receipts').length
/** 送信待ちが残っていて、送っていない(止まっている) */
const stalled = () => store.isStalled(store.trayState())
const rejected = () => store.hasRejected(store.trayState())

/** 端末に残った写真の印 */
const left = () => (stored ?? []).map((p) => `${p.id}${p.queued ? '(送信待ち)' : ''}`)

beforeEach(() => {
  request.mockReset()
  authState.mockReturnValue('ok')
  authListeners.clear()
})

/** 並びの写真の ID(各テストは並びを空にして終わる) */
function currentIds() {
  return store.trayState().photos.map((p) => p.id)
}

describe('表 D 送信待ちのレシートを送った結果', () => {
  it('D1 成功なら写真を並びから消し、読み取りを頼んで次のレシートへ進む', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg'), new File([new Uint8Array([1])], 'b.jpg')])
    respond({ id: 11 }, { id: 12 })
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(2)
    expect(request.mock.calls.filter(([k]) => k === 'POST /api/receipts/:id/read').map(([, p]) => (p as { id: number }).id)).toEqual([11, 12])
    // 送った後の読みは自動の頼み方(読めたものは読み直さない = 表 RR の RR6)
    expect(request.mock.calls.filter(([k]) => k === 'POST /api/receipts/:id/read').map(([, , b]) => b)).toEqual([{ reread: false }, { reread: false }])
    expect(left()).toEqual([])
  })

  it('D2 通信の失敗が送り直しでも続けば、送信待ちのまま止め、次のきっかけで続きから送る', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'))
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(2) // 1 回だけ送り直した
    expect(left()).toEqual([expect.stringContaining('(送信待ち)')])
    expect(stalled()).toBe(true)
    expect(store.trayState().lastFailure).toMatchObject({ status: null, code: 'offline', bytes: 1 }) // 原因の手がかりを残す

    respond({ id: 21 })
    await store.resumeSending()
    expect(left()).toEqual([])
    expect(stalled()).toBe(false)
    expect(store.trayState().lastFailure).toBeNull() // 送れたら消す
  })

  it('D3 401 なら送り直さず、送信待ちのまま止める', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
    respond(new ApiError(401, 'unauthenticated'))
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(1)
    expect(left()).toEqual([expect.stringContaining('(送信待ち)')])
    expect(stalled()).toBe(true)
    respond({ id: 31 })
    await store.resumeSending()
    expect(left()).toEqual([])
  })

  it('D5 口の版が違う(409 contract_mismatch)なら、送れなかったにせず送信待ちのまま止める(表 K の K7 の読み込み直しの後に続きから送る)', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg'), new File([new Uint8Array([1])], 'b.jpg')])
    respond(new ApiError(409, 'contract_mismatch'))
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(1)
    expect(left()).toEqual([expect.stringContaining('(送信待ち)'), expect.stringContaining('(送信待ち)')])
    expect(stalled()).toBe(true)
    respond({ id: 51 }, { id: 52 })
    await store.resumeSending()
    expect(left()).toEqual([])
  })

  it('D6 口が書き込みを止めている(503 writes_frozen)なら、送れなかったにせず送信待ちのまま止める。メンテナンスの間は送らず、抜けた(K1)ら続きから送る', async () => {
    store.startSender(new EventTarget(), Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState }))
    await store.idle()
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
    respond(new ApiError(503, 'writes_frozen'))
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(1)
    expect(left()).toEqual([expect.stringContaining('(送信待ち)')])
    expect(rejected()).toBe(false)
    changeAuth('maintenance')
    request.mockClear()
    await store.resumeSending()
    expect(posts()).toBe(0)
    respond({ id: 71 })
    changeAuth('ok')
    await vi.waitFor(() => expect(left()).toEqual([]))
  })

  it('帯が出ている間(ログインを確かめられない・新しい版を読み込めない)は送らず、送信待ちのまま。帯が消えたら続きから送る', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
    for (const state of ['login_failed', 'update_failed']) {
      authState.mockReturnValue(state)
      await store.sendTray()
      await store.idle()
      expect(posts()).toBe(0)
      expect(left()).toEqual([expect.stringContaining('(送信待ち)')])
    }
    authState.mockReturnValue('ok')
    respond({ id: 61 })
    await store.resumeSending()
    expect(left()).toEqual([])
  })

  it('D4 口に断られたレシートは送信待ちを外して並びに戻し、知らせて、次のレシートへ進む', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg'), new File([new Uint8Array([1])], 'b.jpg')])
    const [first] = currentIds()
    respond(new ApiError(413, 'too_large'), { id: 41 })
    await store.sendTray()
    await store.idle()
    expect(posts()).toBe(2)
    expect(left()).toEqual([first]) // 1 枚目だけが送る前の写真に戻った
    expect(rejected()).toBe(true)
    expect(stored!.map((p) => p.rejected)).toEqual([true]) // 印は写真ごとに端末に残る(開き直しても知らせる)
    await store.dismissRejected()
    expect(rejected()).toBe(false)
    await store.removePhoto(first!)
  })
})

describe('送信待ちの写真', () => {
  it('送信待ちの写真は消せず、「前の続き」も変えられない', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg'), new File([new Uint8Array([1])], 'b.jpg')])
    const [a, b] = currentIds()
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'))
    await store.sendTray()
    await store.idle()
    await store.removePhoto(a!)
    await store.setContinued(b!, true)
    expect((stored ?? []).map((p) => [p.id, p.cont, p.queued])).toEqual([
      [a, false, true],
      [b, false, true],
    ])
    respond({ id: 51 }, { id: 52 })
    await store.resumeSending()
    expect(left()).toEqual([])
  })

  it('送っている途中に「送る」を押しても、後から送信待ちにしたレシートまで送る', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg')])
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let n = 0
    request.mockImplementation(async (path: string) => {
      if (path === 'POST /api/receipts/:id/read') return undefined
      n += 1
      if (n === 1) await gate
      return { id: 60 + n }
    })
    await store.sendTray()
    await store.addPhotos([new File([new Uint8Array([1])], 'b.jpg')])
    await store.sendTray() // 1 枚目を送っている途中
    release()
    await vi.waitFor(() => expect(left()).toEqual([]))
    expect(posts()).toBe(2)
  })
})

describe('止まった送信の続き', () => {
  const file = () => new File([new Uint8Array([1])], 'x.jpg')

  it('送っている途中に通信が戻っても、止まった後にもう 1 回送る(きっかけを取りこぼさない)', async () => {
    await store.addPhotos([file()])
    let n = 0
    request.mockImplementation(async (path: string) => {
      if (path === 'POST /api/receipts/:id/read') return undefined
      n += 1
      if (n === 1) void store.resumeSending() // 1 回目の送信の最中に online が来た
      if (n <= 2) throw new ApiError(null, 'offline')
      return { id: 70 }
    })
    await store.sendTray()
    await store.idle()
    expect(n).toBe(3)
    expect(left()).toEqual([])
  })

  it('online と、アプリが前に出た visibilitychange で続きを送る(隠れた時は送らない)', async () => {
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState })
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'))
    await store.addPhotos([file()])
    await store.sendTray()
    await store.idle()
    expect(stalled()).toBe(true)

    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'), { id: 81 })
    store.startSender(win, doc) // 開いた時に 1 回送る(まだ通信が無い)
    await store.idle()
    expect(stalled()).toBe(true)
    request.mockClear()
    doc.dispatchEvent(new Event('visibilitychange')) // 隠れた
    await store.idle()
    expect(posts()).toBe(0)
    win.dispatchEvent(new Event('online'))
    await store.idle()
    expect(left()).toEqual([])

    await store.addPhotos([file()])
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'), { id: 82 })
    await store.sendTray()
    await store.idle()
    expect(stalled()).toBe(true)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    await store.idle()
    expect(left()).toEqual([])
  })

  it('送信待ちの写真の次に移った写真の「前の続き」は外れ、断られて並びに戻ったレシートにつながらない', async () => {
    await store.addPhotos([file()])
    const [q] = currentIds()
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'))
    await store.sendTray()
    await store.idle()
    await store.addPhotos([file(), file()])
    const [, u1, u2] = currentIds()
    await store.setContinued(u2!, true)
    await store.removePhoto(u1!) // u2 が送信待ちの q の次になる
    expect(store.trayState().photos.find((p) => p.id === u2)!.cont).toBe(false)

    respond(new ApiError(413, 'too_large'))
    await store.resumeSending()
    expect(groupPhotos(store.trayState().photos).map((g) => g.map((p) => p.id))).toEqual([[q], [u2]])
    await store.removePhoto(q!)
    await store.removePhoto(u2!)
  })
})

describe('表 DW 端末に読み書きできないとき', () => {
  const file = (n: number) => new File([new Uint8Array([n])], `${n}.jpg`)
  it('DW2 送信待ちの印を書けなくても送るのは止めず、知らせを出し、書けるようになると書き直して消える(DW1)', async () => {
    await store.addPhotos([file(1), file(2)])
    respond({ id: 91 }, { id: 92 })
    failWrites = true
    try {
      await store.sendTray() // 書けなくても投げない
      expect(store.trayState().retrying).toBe(true)
      await store.idle()
    } finally {
      failWrites = false
    }
    expect(request.mock.calls.filter(([k]) => k === 'POST /api/receipts/:id/read').map(([, p]) => (p as { id: number }).id)).toEqual([91, 92])
    expect(store.trayState().photos).toEqual([])
    expect(stalled()).toBe(false)
    await vi.waitFor(() => expect(store.trayState().retrying).toBe(false), { timeout: 5000 })
    expect(left()).toEqual([])
  }, 15_000)
  it('DW2 並びを変えて書けない → 知らせ(並びが空でも)。書き直しても書けない間は知らせのまま、書けたら消える(DW1)', async () => {
    vi.useFakeTimers()
    try {
      await store.addPhotos([file(1)])
      const [only] = store.trayState().photos
      failWrites = true
      await store.removePhoto(only!.id) // 投げない
      expect(store.trayState().photos).toEqual([])
      expect(store.trayState().retrying).toBe(true)
      expect(store.trayState().retrying).toBe(store.isRetrying()) // 画面に配った知らせは、いつも知らせの条件と同じ
      await vi.advanceTimersByTimeAsync(3000)
      expect(store.trayState().retrying).toBe(true)
      failWrites = false
      await vi.advanceTimersByTimeAsync(3000)
      expect(store.trayState().retrying).toBe(false)
      expect(store.trayState().retrying).toBe(store.isRetrying())
      expect(left()).toEqual([])
    } finally {
      failWrites = false
      vi.useRealTimers()
    }
  })
  it('DW1 前に書けなかった変更も、次の変更が書けると一緒に書けて知らせが消える', async () => {
    await store.addPhotos([file(1), file(2)])
    const [a, b] = currentIds()
    failWrites = true
    await store.removePhoto(a!)
    failWrites = false
    expect(store.trayState().retrying).toBe(true)
    await store.removePhoto(b!)
    expect(store.trayState().retrying).toBe(false)
    expect(store.isRetrying()).toBe(false) // 起きない: 読めていて書けていない変更も無いのに知らせが出る
    expect(left()).toEqual([])
  })
  it('DW6 401 で読み込み直す前に、書けていない変更をもう一度書く', async () => {
    await store.addPhotos([file(1)])
    const [a] = currentIds()
    failWrites = true
    await store.removePhoto(a!)
    failWrites = false
    expect(left()).toEqual([a])
    await draftSaver()
    expect(left()).toEqual([])
    expect(store.trayState().retrying).toBe(false)
  })
  it('DW7 401 で読み込み直す前の書き込みも書けなければ、書けていない変更を失うことを記録する', async () => {
    await store.addPhotos([file(1)])
    const [a] = currentIds()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    failWrites = true
    try {
      await store.removePhoto(a!)
      await draftSaver()
      expect(errors).toHaveBeenCalledWith('tray_persist_lost', { changes: 1 })
    } finally {
      failWrites = false
      errors.mockRestore()
    }
    await draftSaver() // 後始末: 書けるようになった端末に、消した変更を書く
    expect(left()).toEqual([])
  })
  it('DW8 401 で読み込み直す前に書けていない変更が無ければ、何も書かない', async () => {
    await store.addPhotos([file(1)])
    const before = writes()
    await draftSaver()
    expect(writes()).toBe(before)
    await store.removePhoto(currentIds()[0]!) // 後始末
    expect(left()).toEqual([])
  })
  it('DW5 送る処理の初めの読み直しで読めない(前に読めた)→ 送らずに送信待ちのまま止め、前の止まりの理由を消し、次のきっかけで読み直して送る', async () => {
    await store.addPhotos([file(1)])
    // 前の止まり(通信の失敗 = 表 D の D2)の理由を残しておく
    respond(new ApiError(null, 'offline'), new ApiError(null, 'offline'))
    await store.sendTray()
    await store.idle()
    expect(store.trayState().lastFailure).not.toBeNull()
    const before = posts()
    respond({ id: 71 })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    failReads = true
    try {
      await store.sendTray()
      await store.idle()
      expect(posts()).toBe(before)
      expect(stalled()).toBe(true)
      expect(store.trayState().lastFailure).toBeNull()
      expect(errors).toHaveBeenCalledWith('tray_load_failed', expect.any(Error)) // 握りつぶさず記録する(送る処理の側では二重に記録しない)
      expect(errors).not.toHaveBeenCalledWith('receipt_send_failed', expect.anything())
    } finally {
      failReads = false
      errors.mockRestore()
    }
    await store.resumeSending()
    expect(posts()).toBe(before + 1)
    expect(store.trayState().photos).toEqual([])
  })
})
