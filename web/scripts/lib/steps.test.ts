// 手元の写しの手順の並びと失敗の扱い(基盤の表 BK)。一時のディレクトリで確かめる(家族の記録を使わない)
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeReporting, failedNames, markFailed, mirrorImages, need, runSteps, uniqueNames, withDb } from './steps'

describe('表 BK 手元の写しの手順の失敗', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kakeibo-steps-'))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
    process.exitCode = 0
  })
  const placed = () => {
    const a = join(dir, 'd1_x.sql')
    const b = join(dir, 'd1copy_x.json')
    writeFileSync(a, 'a')
    writeFileSync(b, 'b')
    return [a, b, join(dir, 'd1_x_raw.sql')] // 3 つ目は置いていない(飛ばす)
  }

  it('BK1 取得も手順も全部通れば、置いたファイルはそのままで終わりの状態は 0', async () => {
    const paths = placed()
    const ran: string[] = []
    await failedNames(paths, () => runSteps('kakeibo', [['a', () => (ran.push('a'), 'ok')], ['b', () => (ran.push('b'), 'ok')]]))
    expect(ran).toEqual(['a', 'b'])
    expect(readdirSync(dir).sort()).toEqual(['d1_x.sql', 'd1copy_x.json'])
    expect(process.exitCode ?? 0).toBe(0)
  })

  it('BK2 取得が投げたら手順を流さず、途中まで置いたファイルを failed_ にして投げ直す', async () => {
    const paths = placed()
    const ran: string[] = []
    const fetch = () => {
      throw new Error('wrangler の取得が落ちた')
    }
    await expect(
      failedNames(paths, async () => {
        fetch()
        return runSteps('kakeibo', [['a', () => (ran.push('a'), 'ok')]])
      }),
    ).rejects.toThrow('wrangler の取得が落ちた')
    expect(ran).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['failed_d1_x.sql', 'failed_d1copy_x.json'])
  })

  it('BK3 手順が投げたら誤りを出して次の手順へ進み、置いたファイルを failed_ にして終わりの状態を 1 にする', async () => {
    const paths = placed()
    const ran: string[] = []
    await failedNames(paths, () =>
      runSteps('kakeibo', [
        [
          'a',
          () => {
            throw new Error('boom')
          },
        ],
        ['b', () => (ran.push('b'), 'ok')],
      ]),
    )
    expect(ran).toEqual(['b'])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('aが落ちた: boom'))
    expect(readdirSync(dir).sort()).toEqual(['failed_d1_x.sql', 'failed_d1copy_x.json'])
    expect(process.exitCode).toBe(1)
  })

  it('BK4 要る手順が落ちた手順は流さずに「流せない」と出し、落ちた手順に数える(置いたファイルは failed_・終わりの状態は 1)', async () => {
    const paths = placed()
    let read: string | null = null
    const ran: string[] = []
    let failed = 0
    await failedNames(paths, async () => {
      failed = await runSteps('kakeibo', [
        [
          '読む',
          () => {
            throw new Error('壊れた写し')
          },
        ],
        ['使う', () => (ran.push(need(read, '読む')), 'ok')],
      ])
      return failed
    })
    expect(failed).toBe(2)
    expect(readdirSync(dir).sort()).toEqual(['failed_d1_x.sql', 'failed_d1copy_x.json'])
    expect(process.exitCode).toBe(1)
    expect(ran).toEqual([])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('前の手順「読む」が落ちたので流せない'))
    read = 'x'
    expect(need(read, '読む')).toBe('x')
  })

  it('BK5 名前を変えられないファイルがあっても残りは変え、変えられなかった物を全部出して終わりの状態を 1 にする', () => {
    const [a, b] = placed()
    // 変え先に中身のあるディレクトリを置くと rename が断る
    mkdirSync(join(dir, 'failed_d1_x.sql'))
    writeFileSync(join(dir, 'failed_d1_x.sql', 'keep'), 'k')
    assert(a)
    assert(b)
    markFailed([a, b])
    expect(existsSync(join(dir, 'failed_d1copy_x.json'))).toBe(true)
    expect(existsSync(join(dir, 'd1_x.sql'))).toBe(true)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('名前を変えられなかった'))
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(a)) // 変えられなかったファイルの名前を出す
    expect(process.exitCode).toBe(1)
  })

  it('BK5 は BK2 に重なる: 取得が投げて名前も変えられないとき、元の誤りを投げ直す', async () => {
    const [a] = placed()
    assert(a)
    mkdirSync(join(dir, 'failed_d1_x.sql'))
    writeFileSync(join(dir, 'failed_d1_x.sql', 'keep'), 'k')
    await expect(
      failedNames([a], () => {
        throw new Error('取得が落ちた')
      }),
    ).rejects.toThrow('取得が落ちた')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('名前を変えられなかった'))
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(a))
    expect(process.exitCode).toBe(1)
  })

  it('BK5 は BK3 に重なる: 手順が落ちて名前も変えられないとき、残りは変え、変えられなかった物を出して 1', async () => {
    const [a, b] = placed()
    assert(a)
    assert(b)
    mkdirSync(join(dir, 'failed_d1_x.sql'))
    writeFileSync(join(dir, 'failed_d1_x.sql', 'keep'), 'k')
    await failedNames([a, b], () =>
      runSteps('kakeibo', [
        [
          '戻す',
          () => {
            throw new Error('違う')
          },
        ],
      ]),
    )
    expect(existsSync(join(dir, 'failed_d1copy_x.json'))).toBe(true)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(a))
    expect(process.exitCode).toBe(1)
  })

  it('BK6 画像の手順だけが落ちたら、写しのファイルはそのままで終わりの状態は 1(写しは戻すのに使える)', async () => {
    const paths = placed()
    const ran: string[] = []
    await failedNames(paths, () =>
      runSteps('kakeibo', [
        [
          '画像',
          () => {
            throw new Error('1 枚を落とせない')
          },
          'image',
        ],
        ['戻す', () => (ran.push('戻す'), 'ok')],
      ]),
    )
    expect(ran).toEqual(['戻す'])
    expect(readdirSync(dir).sort()).toEqual(['d1_x.sql', 'd1copy_x.json'])
    expect(process.exitCode).toBe(1)
  })

  it('BK3 と BK6 が両方当たれば BK3(写しのファイルを failed_ にする)', async () => {
    const paths = placed()
    const boom = (m: string) => () => {
      throw new Error(m)
    }
    await failedNames(paths, () => runSteps('kakeibo', [['画像', boom('画像'), 'image'], ['戻す', boom('戻す')]]))
    expect(readdirSync(dir).sort()).toEqual(['failed_d1_x.sql', 'failed_d1copy_x.json'])
    expect(process.exitCode).toBe(1)
  })

  describe('BK7 画像の 1 枚ずつ', () => {
    const images = (dirOf: string) => ({ root: join(dirOf, 'r2') })
    it('BK7 落とせない・大きさが表と違う画像は失敗に数えて手元から消し、残りの画像も落とす', () => {
      const { root } = images(dir)
      const fetched: string[] = []
      const fetch = (key: string, file: string) => {
        fetched.push(key)
        if (key === 'a/down.jpg') {
          writeFileSync(file, 'ab') // 途中まで書いてから投げる
          throw new Error('網が切れた')
        }
        writeFileSync(file, key === 'b/short.jpg' ? 'xx' : 'abcd')
      }
      expect(() =>
        mirrorImages(
          [
            { r2_key: 'a/down.jpg', byte_size: 4 },
            { r2_key: 'b/short.jpg', byte_size: 4 },
            { r2_key: 'c/ok.jpg', byte_size: 4 },
          ],
          root,
          fetch,
        ),
      ).toThrow('2 枚を落とせないか大きさが表と違う')
      expect(fetched).toEqual(['a/down.jpg', 'b/short.jpg', 'c/ok.jpg'])
      expect(existsSync(join(root, 'a/down.jpg'))).toBe(false) // 半端なファイルを残さない
      expect(existsSync(join(root, 'b/short.jpg'))).toBe(false) // 次の回に落とし直す
      expect(existsSync(join(root, 'c/ok.jpg'))).toBe(true)
      // 次の回: 合った画像は落とし直さず、消した画像は落とし直す
      fetched.length = 0
      expect(mirrorImages([{ r2_key: 'b/short.jpg', byte_size: 4 }, { r2_key: 'c/ok.jpg', byte_size: 4 }], root, (k, f) => (fetched.push(k), writeFileSync(f, 'abcd')))).toContain('今回 1 枚')
      expect(fetched).toEqual(['b/short.jpg'])
    })

    it('BK7 置き場の外を指す鍵は落とさず消さない(失敗に数える)', () => {
      const { root } = images(dir)
      const outside = join(dir, 'd1_keep.sql')
      writeFileSync(outside, 'keep')
      const fetch = vi.fn()
      expect(() => mirrorImages([{ r2_key: '../d1_keep.sql', byte_size: 1 }], root, fetch)).toThrow('置き場の外')
      expect(fetch).not.toHaveBeenCalled()
      expect(existsSync(outside)).toBe(true)
    })

    it('BK7 大きさの違う画像を手元から消せなければ、それも失敗に書いて残りを続ける', () => {
      const { root } = images(dir)
      // 消せない物 = 中身のあるディレクトリ(大きさが表と違う)
      mkdirSync(join(root, 'd/dir.jpg'), { recursive: true })
      writeFileSync(join(root, 'd/dir.jpg', 'x'), 'x')
      const fetched: string[] = []
      expect(() =>
        mirrorImages(
          [
            { r2_key: 'd/dir.jpg', byte_size: 999999 },
            { r2_key: 'e/ok.jpg', byte_size: 4 },
          ],
          root,
          (k, f) => (fetched.push(k), writeFileSync(f, 'abcd')),
        ),
      ).toThrow('手元から消せなかった')
      expect(fetched).toEqual(['e/ok.jpg'])
    })
  })

  it('同じ名前は 1 回だけ取る(並びは最初に出た順)', () => {
    expect(uniqueNames(['family-2', 'mother-2', 'family-2'])).toEqual(['family-2', 'mother-2'])
  })

  it('開いた SQLite を閉じる: 閉じる誤りは出すだけで、手順の結果(返した値・投げた誤り)を変えない', async () => {
    const closing = {
      close: () => {
        throw new Error('閉じる誤り')
      },
    }
    await expect(
      withDb(
        () => closing,
        () => {
          throw new Error('比べた差')
        },
        'kakeibo',
      ),
    ).rejects.toThrow('比べた差')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('kakeibo: 手元の SQLite を閉じられなかった: 閉じる誤り')) // 閉じる誤りも黙って捨てない
    const closed = vi.fn()
    expect(await withDb(() => ({ close: closed }), () => 'ok', 'kakeibo')).toBe('ok')
    expect(closed).toHaveBeenCalledTimes(1)
    // 手順が通った後に閉じる誤り: 出すだけで結果は変えない
    vi.mocked(console.error).mockClear()
    expect(await withDb(() => closing, () => 'ok', 'kakeibo-mother')).toBe('ok')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('kakeibo-mother: 手元の SQLite を閉じられなかった'))
    expect(process.exitCode ?? 0).toBe(0) // 閉じる誤りは終わりの状態も変えない
    vi.mocked(console.error).mockClear()
    closeReporting(closing, 'x')
    expect(console.error).toHaveBeenCalledTimes(1)
  })
})
