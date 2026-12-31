// 利用者の表(users)。正本: docs/設計/データと照合.md §1.2、基盤 §3.1
import { z } from 'zod'
import { int, text } from './columns'
import { read, write } from './run'

export const userByEmail = read(
  'SELECT id, email, display_name FROM users WHERE email = ?',
  z.strictObject({ id: int, email: text, display_name: text }),
  (email: string) => [email],
)

/** 振込の画面の人(利用者の id の順。表 TR) */
export const members = read('SELECT id, display_name FROM users ORDER BY id', z.strictObject({ id: int, display_name: text }))

/** 利用者を足す(運用だけの API `POST /api/ops/users` だけが使う = 画面の API は users を書かない。基盤 §9.5) */
export const insertUser = write('INSERT INTO users (email, display_name, created_at) VALUES (?, ?, ?)', (email: string, displayName: string, now: string) => [
  email,
  displayName,
  now,
])

/** 利用者の呼び名とメールを替える(運用だけの API `PUT /api/ops/users/:id` だけが使う。表 UR) */
export const updateUser = write('UPDATE users SET email = ?, display_name = ? WHERE id = ?', (id: number, email: string, displayName: string) => [email, displayName, id])

/** 替える前に読む利用者(全員。表 UR が居るか・重なるかを見る) */
export const usersForUpdate = read('SELECT id, email, display_name FROM users ORDER BY id', z.strictObject({ id: int, email: text, display_name: text }))

/** 同じメールの利用者が先に入った(運用の操作の回の重なり) */
export const isDuplicateUserEmail = (e: unknown) => e instanceof Error && e.message.includes('UNIQUE constraint failed: users.email')
