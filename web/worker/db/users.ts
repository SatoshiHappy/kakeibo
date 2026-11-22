// 利用者の表(users)。正本: docs/設計/データと照合.md §1.2、基盤 §3.1
import { z } from 'zod'
import { int, text } from './columns'
import { read } from './run'

export const userByEmail = read(
  'SELECT id, email, display_name FROM users WHERE email = ?',
  z.strictObject({ id: int, email: text, display_name: text }),
  (email: string) => [email],
)
