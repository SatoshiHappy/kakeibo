// 体が JSON の API が、体を契約の schema で読む(読めない JSON は schema の失敗と同じに扱う = 400 invalid_body は API が返す)
import type { Context } from 'hono'
import type { z } from 'zod'

export async function jsonBody<T extends z.ZodType>(c: Context, schema: T) {
  return schema.safeParse(await c.req.json().catch(() => undefined))
}
