// 送信待ちのレシートを裏で送る(データと照合 §2.1・表 D)。口と端末の置き場を差し替えて、送った結果ごとの動作を確かめる
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { groupPhotos } from './tray'

type Stored = { id: string; jpeg: ArrayBuffer; cont: boolean; queued?: boolean; rejected?: boolean }
let stored: Stored[] | undefined
/** true の間は端末への書き込みが失敗する(容量切れなど) */
let failWrites = false
vi.mock('idb-keyval', () => ({
  get: async () => stored,
  update: async (_k: string, fn: (old: Stored[] | undefined) => Stored[]) => {
    if (failWrites) throw new Error('quota')
    stored = fn(stored)
  },
}))
vi.mock('./photo', () => ({ shrinkToJpeg: async () => new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) }))
const request = vi.fn()
const authState = vi.fn(() => 'ok')
vi.mock('./query', () => ({
  api: { registerDraftSaver: () => undefined, request: (...a: unknown[]) => request(...a), authState: () => authState() },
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

describe('端末に書けないとき', () => {
  it('送れたレシートの読み取りを頼み、残りのレシートも送り続ける', async () => {
    await store.addPhotos([new File([new Uint8Array([1])], 'a.jpg'), new File([new Uint8Array([1])], 'b.jpg')])
    respond({ id: 91 }, { id: 92 })
    failWrites = true
    try {
      await expect(store.sendTray()).rejects.toBeInstanceOf(store.NotSaved) // 書けなかったことは呼び手に返す
      await store.idle()
    } finally {
      failWrites = false
    }
    expect(request.mock.calls.filter(([k]) => k === 'POST /api/receipts/:id/read').map(([, p]) => (p as { id: number }).id)).toEqual([91, 92])
    expect(store.trayState().photos).toEqual([])
    expect(store.isStalled(store.trayState())).toBe(false)
  })
})
