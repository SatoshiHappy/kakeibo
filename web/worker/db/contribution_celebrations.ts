// 振込のお祝いを出した印(contribution_celebrations)。正本: docs/設計/データと照合.md §1.27・表 CB
import { z } from 'zod'
import { int } from './columns'
import { read, write } from './run'

/** その人のその月分の印があるか(あれば 1 行) */
export const celebrationOf = read('SELECT 1 AS found FROM contribution_celebrations WHERE user_id = ? AND month = ?', z.strictObject({ found: int }), (userId: number, month: string) => [
  userId,
  month,
])

/** 印を入れる(表 CB の CB2。記録と同じ tx で、印が無いと読んだときだけ) */
export const insertCelebration = write('INSERT INTO contribution_celebrations (user_id, month, created_at) VALUES (?, ?, ?)', (userId: number, month: string, now: string) => [
  userId,
  month,
  now,
])
