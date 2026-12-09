// 要求の入口と、した人(表 EH の via・done_by)。MCP は画面の API を中から呼ぶときヘッダー VIA_HEADER に 'mcp' を付ける(worker/mcp.ts)。
// ほかの値・無しは 'screen'。ヘッダーは呼ぶ側の申告なので、変えられるのは入口の名前だけ(した人はログインした人。表 EH の EH12)
import type { Context } from 'hono'
import type { HistoryBy } from '../db/entry_history'
import type { AppEnv } from '../types'

export const VIA_HEADER = 'X-Kakeibo-Via'

/** DO の入口で、ログインした人を渡す見出し(S2.5b から Worker が必ず上書きして付ける = 画面が付けた値は効かない。基盤 §9.1) */
export const STORE_USER_HEADER = 'x-kakeibo-user'

/** エージェント専用の入口(表 AG)で、呼び手が頼んだメンバーのメールを渡す見出し(chatpimaru の worker/apps と同じ名前) */
export const AGENT_MEMBER_HEADER = 'x-agent-member-email'

export const historyBy = (c: Context<AppEnv>): HistoryBy => ({ via: c.req.header(VIA_HEADER) === 'mcp' ? 'mcp' : 'screen', doneBy: c.get('user').id })
