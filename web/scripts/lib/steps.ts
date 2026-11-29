// 手元の写しの手順の並びと失敗の扱い(基盤の表 BK)。backup(scripts/backup.mjs)の DO の道がこの規則を使う(D1 の道は 2026-11-30 に外した)
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

/** 1 つの手順 = [名前, 流す関数(出す文を返す), 種類]。種類 image = 画像の手順(落ちても写しのファイルは戻すのに使える = BK6)。省けば写しを作る・確かめる手順(BK3) */
export type Step = readonly [label: string, run: () => string | Promise<string>, kind?: 'image']

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 手順を並びの順に 1 つずつ流す。落ちた手順は誤りを出して次へ進み、終わりの状態を 1 にする。返すのは、落ちた写しの手順の数(BK3。画像の手順 = BK6 は数えない) */
export async function runSteps(name: string, steps: readonly Step[]): Promise<number> {
  let failed = 0
  for (const [label, run, kind] of steps) {
    try {
      console.log(`${label}: ${await run()}`)
    } catch (e) {
      console.error(`${name}: ${label}が落ちた: ${messageOf(e)}`)
      process.exitCode = 1
      if (kind !== 'image') failed += 1
    }
  }
  return failed
}

/** 前の手順の結果。無ければ(その手順が落ちた)この手順は流せない(BK4。黙って飛ばさない) */
export function need<T>(value: T | null, label: string): T {
  if (value === null) throw new Error(`前の手順「${label}」が落ちたので流せない`)
  return value
}

/** この回に置いたファイルを failed_ の名前に変える。1 つが変えられなくても残りを変え、変えられなかった物を全部出して 1 にする(BK5) */
export function markFailed(paths: readonly string[]) {
  const left: string[] = []
  for (const p of paths) {
    if (!existsSync(p)) continue
    const to = join(dirname(p), `failed_${basename(p)}`)
    try {
      renameSync(p, to)
      console.error(`確かめが落ちた写しの名前を変えた: ${to}`)
    } catch (e) {
      left.push(`${p}(${messageOf(e)})`)
    }
  }
  if (left.length > 0) {
    console.error(`確かめが落ちた写しの名前を変えられなかった(戻すときに選ばない):\n${left.join('\n')}`)
    process.exitCode = 1
  }
}

/** 1 つの世帯の写しを取る(steps は落ちた手順の数を返す)。取得が投げたら(BK2)・手順が落ちたら(BK3・BK4)、この回に置いたファイルを failed_ の名前にする */
export async function failedNames(paths: readonly string[], steps: () => Promise<number>): Promise<void> {
  let failed: number
  try {
    failed = await steps()
  } catch (e) {
    markFailed(paths)
    throw e
  }
  if (failed > 0) markFailed(paths)
}

/** 手元の SQLite などを閉じる。閉じる誤りは出すだけで投げない(呼ぶ側の結果 = 返した値・投げた誤りを変えない。表 BK の注)。label = どの世帯・どの物か */
export function closeReporting(db: { close(): void } | null | undefined, label: string) {
  try {
    db?.close()
  } catch (e) {
    console.error(`${label}: 手元の SQLite を閉じられなかった: ${messageOf(e)}`)
  }
}

/** 手元の SQLite などを開いて fn に渡し、必ず閉じる(閉じる誤りは closeReporting) */
export async function withDb<D extends { close(): void }, T>(open: () => D | Promise<D>, fn: (db: D) => T | Promise<T>, label: string): Promise<T> {
  const db = await open()
  try {
    return await fn(db)
  } finally {
    closeReporting(db, label)
  }
}

/** 同じ名前は 1 回だけ取る(同じ置き場に重ねて書かない = 表 BK の注) */
export const uniqueNames = (names: readonly string[]) => [...new Set(names)]

/**
 * 写しの receipt_images が指す画像を置き場(dir)に落とし、大きさが表と合うかを確かめる(表 BK の BK7)。既にある画像は落とし直さない。
 * 1 枚が落ちても残りを落とし、落ちた数で投げる(= 画像の手順の失敗 BK6)。落とせなかった・大きさの違う画像は手元から消す(次の回に落とし直す)。
 * 置き場の外を指す鍵は落とさず消さない。fetch = R2 から 1 枚を落とす関数(wrangler)
 */
export function mirrorImages(images: readonly { r2_key: string; byte_size: number }[], dir: string, fetch: (key: string, file: string) => void): string {
  const root = resolve(dir)
  let fetched = 0
  const failed: string[] = []
  for (const { r2_key, byte_size } of images) {
    const file = resolve(root, r2_key)
    if (!file.startsWith(root + sep)) {
      failed.push(`${r2_key}(置き場の外を指す鍵。落とさない)`)
      continue
    }
    const drop = (why: string) => {
      try {
        rmSync(file, { force: true }) // 次の回に落とし直す(半端なファイルを残さない)
        failed.push(`${r2_key}(${why}。手元から消した)`)
      } catch (e) {
        failed.push(`${r2_key}(${why}。手元から消せなかった: ${messageOf(e)})`)
      }
    }
    try {
      if (!existsSync(file)) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        fetch(r2_key, file)
        fetched += 1
      }
      const size = statSync(file).size
      if (size !== byte_size) drop(`表 ${byte_size} / 落とした ${size}`)
    } catch (e) {
      drop(messageOf(e).split('\n')[0] ?? '')
    }
  }
  if (failed.length > 0) throw new Error(`${failed.length} 枚を落とせないか大きさが表と違う: ${failed.join('・')}`)
  return `${images.length} 枚(今回 ${fetched} 枚を落とした)・置き場 ${root}`
}
