// 振込のお祝いの写真(データと照合 §4.15・表 CB)。顔の写真なので公開のリポジトリに入れず、R2 に置いてログインした人だけに配る
// 置くのは手で(`npx wrangler r2 object put kakeibo-receipts/celebration/couple.webp --file <写真> --remote`。docs/運用/本番の手順.md)。無ければ 404 で、画面は写真を除いて出す
import { Hono } from 'hono'
import { serveR2Image } from '../http/r2'
import type { AppEnv } from '../types'

export const CELEBRATION_PHOTO_KEY = 'celebration/couple.webp'

export const celebration = new Hono<AppEnv>()

// DB を読まない(tx 0 回)。レシートの写真と同じく、毎回 ETag で聞き直させる(同じ写真なら 304)
celebration.get('/photo', (c) => serveR2Image(c, CELEBRATION_PHOTO_KEY, 'image/webp'))
