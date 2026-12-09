// エージェント専用の入口(基盤の表 AG。約束 = chatpimaru の基盤 §6。aisee の worker/agent.ts と同じ形): 家族のエージェントがサービスバインディングの名前つきの入口で呼ぶ。
// 公開の URL と Access を通らないので、誰が入れるかを秘密の値 AGENT_EMAILS の一覧で決める。一覧を通った後は、公開の入口と同じに表 HD の HD3〜HD9 を通す
import { WorkerEntrypoint } from 'cloudflare:workers'
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { forwardToHousehold } from './front'
import { AGENT_MEMBER_HEADER } from './http/via'
import type { Bindings } from './types'

/** 一覧(コンマ区切り)に、メールがあるか。前後の空白を除いて小文字で比べる。秘密の値が無い・空なら誰も通さない */
export function isAgentEmail(email: string, list: string | undefined): boolean {
  const allowed = (list ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '')
  return allowed.includes(email.trim().toLowerCase())
}

export const agentFront = new Hono<{ Bindings: Bindings }>()

// 公開の入口と同じ応答の見出し(Worker が作る断りの応答にも付ける)
agentFront.use('*', secureHeaders())

agentFront.all('*', async (c) => {
  // AG1: 中身は MCP だけ(道具は画面の API を DO の中から呼ぶので、ほかのパスは要らない)
  if (c.req.path !== '/api/mcp') return c.json({ error: 'not_found' }, 404)
  // AG2
  const email = c.req.header(AGENT_MEMBER_HEADER)?.trim().toLowerCase()
  if (!email) return c.json({ error: 'unauthenticated' }, 401)
  // AG3(一覧に無いメールは記録しない = 個人の情報をログに残さない)
  if (!isAgentEmail(email, c.env.AGENT_EMAILS)) {
    console.error('agent_email_refused')
    return c.json({ error: 'forbidden' }, 403)
  }
  // AG4
  return forwardToHousehold(c, email)
})

agentFront.onError((err, c) => {
  console.error('unhandled', err.name)
  return c.json({ error: 'internal' }, 500)
})

/** 名前つきの入口(chatpimaru の wrangler.jsonc の services の entrypoint が指す) */
export class AgentEntry extends WorkerEntrypoint<Bindings> {
  override fetch(request: Request): Promise<Response> {
    return Promise.resolve(agentFront.fetch(request, this.env, this.ctx))
  }
}
