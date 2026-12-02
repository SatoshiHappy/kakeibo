// R2 の画像を配る(レシートの写真・振込のお祝いの写真)。URL だけで端末に控えさせず、毎回 R2 の ETag で聞き直させる(同じ画像なら 304 で中身を送らない)
import type { Context } from 'hono'
import type { AppEnv } from '../types'

export async function serveR2Image(c: Context<AppEnv>, key: string, contentType: string) {
  const obj = await c.env.RECEIPTS.get(key, { onlyIf: c.req.raw.headers })
  if (!obj) return c.json({ error: 'not_found' }, 404)
  const headers = { 'content-type': contentType, 'cache-control': 'private, no-cache', etag: obj.httpEtag }
  if (!('body' in obj)) return new Response(null, { status: 304, headers })
  return new Response(obj.body, { headers })
}
