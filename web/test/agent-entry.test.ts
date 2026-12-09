// エージェント専用の入口(基盤の表 AG)を行ごとに通す。aisee の test/agent-entry.test.ts と同じ形。
// 世帯の対応(秘密の値 HOUSEHOLD_MAP)はテストで足した利用者から作るので、行の振る舞いは agentFront に workerEnv を渡して通し、名前つきの入口の配線は exports から通す
import { exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { agentFront, isAgentEmail } from '../worker/agent'
import { AGENT_MEMBER_HEADER, STORE_USER_HEADER } from '../worker/http/via'
import type { Bindings } from '../worker/types'
import { addUser } from './db'
import { ORIGIN, request, serveTestCerts, workerEnv } from './helpers'

const ALICE = 'alice@example.com'
/** 一覧にあるが、世帯の対応に無い人 */
const DAVE = 'dave@example.com'
const LIST = `${ALICE}, Dave@Example.com`

beforeEach(async () => {
  serveTestCerts()
  await addUser(ALICE, 'アリス')
})

let rpcId = 0
const rpcBody = (method: string, params: unknown) => JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
const rpcHeaders = (email: string | null, extra: Record<string, string> = {}) => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  ...(email === null ? {} : { [AGENT_MEMBER_HEADER]: email }),
  ...extra,
})

/** 専用の入口へ MCP の JSON-RPC を送る(バインディングの呼び手と同じ形。Access の証明も Origin も付けない) */
function agentRpc(method: string, params: unknown, opts: { email?: string | null; path?: string; headers?: Record<string, string>; vars?: Partial<Bindings> } = {}) {
  const { email = ALICE, path = '/api/mcp', headers = {}, vars = {} } = opts
  return agentFront.request(`${ORIGIN}${path}`, { method: 'POST', headers: rpcHeaders(email, headers), body: rpcBody(method, params) }, workerEnv({ AGENT_EMAILS: LIST, ...vars }))
}

/** 道具の応答の中の、中の API の状態の番号 */
async function toolStatus(res: Response): Promise<number> {
  expect(res.status).toBe(200)
  const body = await res.json<{ result: { content: { text: string }[] } }>()
  return (JSON.parse(body.result.content[0]!.text) as { status: number }).status
}

const listCategories = { name: 'list_item_categories', arguments: {} }

describe('表 AG', () => {
  it('AG1 /api/mcp でないパス → 404', async () => {
    const res = await agentRpc('tools/list', {}, { path: '/api/me' })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })

  it('AG2 メールの見出しが無い・空 → 401', async () => {
    expect((await agentRpc('tools/list', {}, { email: null })).status).toBe(401)
    expect((await agentRpc('tools/list', {}, { email: '  ' })).status).toBe(401)
  })

  it('AG3 一覧に無いメール → 403', async () => {
    const res = await agentRpc('tools/list', {}, { email: 'carol@example.com' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })

  it('AG3 一覧との比べ方: 前後の空白を除き、大小の字を区別しない(一覧の側も、渡すメールの側も)', () => {
    expect(isAgentEmail(' DAVE@example.COM ', LIST)).toBe(true)
    expect(isAgentEmail('carol@example.com', LIST)).toBe(false)
    expect(isAgentEmail(ALICE, undefined)).toBe(false)
  })

  it('AG3 秘密の値が無い・空 → 一覧のメールでも 403(誰も通さない)', async () => {
    for (const list of [undefined, '', ' , ']) expect((await agentRpc('tools/list', {}, { vars: { AGENT_EMAILS: list } })).status).toBe(403)
  })

  it('AG4 一覧のメール → 公開の入口と同じ MCP の道具の一覧を返し、道具はその人として中の API を呼ぶ(表 HD の HD9)', async () => {
    const viaAgent = await agentRpc('tools/list', {}, { email: '  ALICE@example.com ' })
    expect(viaAgent.status).toBe(200)
    const names = (await viaAgent.json<{ result: { tools: { name: string }[] } }>()).result.tools.map((t) => t.name)
    expect(names).toContain('list_item_categories')
    expect(await toolStatus(await agentRpc('tools/call', listCategories))).toBe(200)
  })

  it('AG4 一覧にあっても世帯の対応に無い → 403(表 HD の HD4)', async () => {
    const res = await agentRpc('tools/call', listCategories, { email: DAVE })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })

  it('AG4 世帯の対応にあるが世帯の DO の users に無い → DO が 403(表 HD の HD7)。要求が付けた x-kakeibo-user は効かない(見出しのメールで上書きする = 付けた ALICE として通らない)', async () => {
    const map = JSON.stringify({ [ALICE]: 'family', [DAVE]: 'family' })
    const res = await agentRpc('tools/call', listCategories, { email: DAVE, headers: { [STORE_USER_HEADER]: ALICE }, vars: { HOUSEHOLD_MAP: map } })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })

  it('AG4 世帯の対応が読めない → 500(表 HD の HD3)・凍結の間の MCP の POST → 503(HD5)', async () => {
    expect((await agentRpc('tools/list', {}, { vars: { HOUSEHOLD_MAP: 'not json' } })).status).toBe(500)
    expect((await agentRpc('tools/list', {}, { vars: { WRITES_FROZEN: '1' } })).status).toBe(503)
  })
})

describe('名前つきの入口の配線と、公開の入口から専用の入口の扱いを受けられないこと(chatpimaru の基盤 §6 の守る条件)', () => {
  it('AgentEntry は index.ts から出ていて、Worker の環境を渡して表 AG の入口に届く(テストの環境の一覧を通り、世帯の対応が無いので HD3 の 500)', async () => {
    const entry = (exports as unknown as { AgentEntry: Fetcher }).AgentEntry
    expect((await entry.fetch(new Request(`${ORIGIN}/api/mcp`, { method: 'POST', headers: rpcHeaders(null), body: rpcBody('tools/list', {}) }))).status).toBe(401)
    const res = await entry.fetch(new Request(`${ORIGIN}/api/mcp`, { method: 'POST', headers: rpcHeaders(ALICE), body: rpcBody('tools/list', {}) }))
    expect(res.status).toBe(500)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('Worker の既定の入口(index.ts の fetch)に見出し x-agent-member-email を付けても、Access の証明が無ければ 401', async () => {
    const worker = (exports as unknown as { default: Fetcher }).default
    const res = await worker.fetch(new Request(`${ORIGIN}/api/mcp`, { method: 'POST', headers: rpcHeaders(ALICE), body: rpcBody('tools/list', {}) }))
    expect(res.status).toBe(401)
  })

  it('公開の入口(front)に見出し x-agent-member-email を付けても、Access の証明が無ければ 401', async () => {
    const res = await request('/api/mcp', { method: 'POST', headers: rpcHeaders(ALICE), body: rpcBody('tools/list', {}) }, { AGENT_EMAILS: LIST })
    expect(res.status).toBe(401)
  })
})
