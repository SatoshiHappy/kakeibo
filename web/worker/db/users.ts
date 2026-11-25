// 利用者の表(users)。正本: docs/設計/データと照合.md §1.2、基盤 §3.1
import { z } from 'zod'
import { int, intOrNull, text } from './columns'
import { read, write } from './run'

export const userByEmail = read(
  'SELECT id, email, display_name FROM users WHERE email = ?',
  z.strictObject({ id: int, email: text, display_name: text }),
  (email: string) => [email],
)

/** 振込の画面の人(利用者の id の順)と負担額(§1.2・表 TR) */
export const members = read('SELECT id, display_name, contribution FROM users ORDER BY id', z.strictObject({ id: int, display_name: text, contribution: intOrNull }))

/** 負担額を書く(表 TD の 9) */
export const setContribution = write('UPDATE users SET contribution = ? WHERE id = ?', (id: number, contribution: number | null) => [contribution, id])
