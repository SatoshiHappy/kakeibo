// 利用者の表(users)。正本: docs/設計/データと照合.md §1.2、基盤 §3.1
import type { User } from '../types'

export async function userByEmail(db: D1Database, email: string) {
  return db.prepare('SELECT id, email, display_name FROM users WHERE email = ?').bind(email).first<User>()
}
