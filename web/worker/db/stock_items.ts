// 消耗品の品物(stock_items)。正本: docs/設計/データと照合.md §1.14
import { z } from 'zod'
import { flag, int, text, textOrNull } from './columns'
import { read, write } from './run'

/** すべての品物の id とやめた時刻(保存で選べる品物の確かめ。§1.6) */
export const stockRetirements = read('SELECT id, retired_at FROM stock_items', z.strictObject({ id: int, retired_at: textOrNull }))

/** 確かめて保存の画面の品物の並び */
export const stockChoices = read(
  'SELECT id, name, retired_at IS NOT NULL AS retired FROM stock_items ORDER BY name, id',
  z.strictObject({ id: int, name: text, retired: flag }),
)

/** やめていない品物(AI の読み取りに渡す) */
export const activeStockItems = read('SELECT id, name FROM stock_items WHERE retired_at IS NULL ORDER BY id', z.strictObject({ id: int, name: text }))

export const stockRetiredAt = read('SELECT retired_at FROM stock_items WHERE id = ?', z.strictObject({ retired_at: textOrNull }), (id: number) => [id])

/** 品物を入れる・直す文が、名前の重なり(UNIQUE)で断られた誤りか */
export const isDuplicateStockName = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: stock_items.name')

/** 品物を入れる。名前が重なれば UNIQUE で投げる */
export const insertStockItem = write(
  'INSERT INTO stock_items (name, notify_days, created_by, created_at) VALUES (?, ?, ?, ?)',
  (name: string, notifyDays: number, createdBy: number, at: string) => [name, notifyDays, createdBy, at],
)

/**
 * 名前・知らせる日数を直す・やめる/戻す(渡さない値は今のまま)。名前が重なれば UNIQUE で投げる。
 * retired: undefined = 変えない・true = やめる(やめた時刻は前の値を保つ)・false = 戻す
 */
export const updateStockItem = write(
  `UPDATE stock_items SET
     name = COALESCE(?, name),
     notify_days = COALESCE(?, notify_days),
     retired_at = CASE WHEN ? IS NULL THEN retired_at WHEN ? = 1 THEN COALESCE(retired_at, ?) ELSE NULL END
   WHERE id = ?`,
  (id: number, b: { name?: string; notifyDays?: number; retired?: boolean }, now: string) => [
    b.name ?? null,
    b.notifyDays ?? null,
    b.retired === undefined ? null : 1,
    b.retired ? 1 : 0,
    now,
    id,
  ],
)

/** 知らせた印を入れる(まだ入っていないときだけ) */
export const markAlerted = write('UPDATE stock_items SET alerted_at = ? WHERE id = ? AND alerted_at IS NULL', (id: number, at: string) => [at, id])

/** 知らせた印を外す */
export const clearAlerted = write('UPDATE stock_items SET alerted_at = NULL WHERE id = ?', (id: number) => [id])
