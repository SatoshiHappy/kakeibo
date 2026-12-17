// Claude Code からの入力の口(MCP)。正本: docs/設計/基盤.md §5
// 道具は画面の API を Worker の中から呼ぶ薄い口にする。規則(検査・突き合わせ・按分)は API の 1 か所に置いたまま、ここに書き写さない。
// ログインの判定は Worker の入口(front.ts)がこの要求にも掛かる。中から呼ぶ API には、DO の入口(auth.ts の storeEntry)が確かめた人を同じ見出しで渡す。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { KIND_CODES, KIND_RULES, kindsWith } from '../shared/kinds'
import { formBody } from '../shared/form'
import { createBody, deleteExpenseQuery, expectedFields, expenseBody, itemCategoryBody, month } from '../shared/contracts/inputs'
import { STORE_USER_HEADER, VIA_HEADER } from './http/via'
import type { AppEnv } from './types'

const expenseFields = expenseBody.shape

type Api = Hono<AppEnv>

/** 中の API の応答は JSON のはずだが、ミドルウェアが文字で返すこと(CSRF の 403 など)もある。読めなければ文字のまま返す。 */
export function jsonOrText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** 画面の API を、受けた要求と同じ人として呼ぶ。 */
function caller(api: Api, c: Context<AppEnv>) {
  const origin = new URL(c.req.url).origin
  return async (path: string, init: { method?: string; json?: unknown; form?: FormData } = {}): Promise<CallToolResult> => {
    // 前の内容を残すとき、入口を MCP とする(表 EH の EH8)
    const headers = new Headers({ origin, [VIA_HEADER]: 'mcp' })
    // 中の API(DO の入口 = auth.ts の storeEntry・opsEntry)は、この見出しの人として通す。受けた要求の見出し(Worker の入口 front.ts が確かめた人・運用の操作の as)をそのまま写す(無ければ中の API が断る)
    const storeUser = c.req.header(STORE_USER_HEADER)
    if (storeUser !== undefined) headers.set(STORE_USER_HEADER, storeUser)
    let body: BodyInit | undefined
    if (init.json !== undefined) {
      headers.set('content-type', 'application/json')
      body = JSON.stringify(init.json)
    } else if (init.form) {
      body = init.form
    }
    const res = await api.request(`${origin}/api${path}`, { method: init.method ?? 'GET', headers, body }, c.env)
    const text = await res.text()
    const payload = { status: res.status, body: text === '' ? null : jsonOrText(text) }
    return { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: res.status >= 400 }
  }
}

function buildServer(call: ReturnType<typeof caller>) {
  const server = new McpServer({ name: 'kakeibo', version: '1.0.0' })
  const read = { readOnlyHint: true }

  server.registerTool(
    'list_item_categories',
    { description: '商品カテゴリの一覧(id・名前・やめたか)。支出の商品に付ける商品カテゴリを選ぶときに読む。', annotations: read },
    () => call('/item-categories'),
  )
  server.registerTool(
    'list_payment_methods',
    {
      description:
        '支払元の一覧 paidFrom(paymentMethod・fromAssetId・名前。支出を足す・直すときはこの組から選び、2 つの値をそのまま渡す。家計の買い物は楽天カード、家族が自分の財布で立て替えたら「〇〇の財布」)と、過去の支出が持つ決済方法の名前 paymentMethods、家族の一覧 people(userId・名前。商品の負担を自費にするときの burdenUserId)。',
      annotations: read,
    },
    () => call('/payment-methods'),
  )
  server.registerTool(
    'list_expenses',
    { description: 'その月の支出の一覧。二重に入れないよう、追加の前に同じ日・同じ店・同じ額が無いかを確かめる。', inputSchema: { month }, annotations: read },
    ({ month }) => call(`/expenses?month=${month}`),
  )
  server.registerTool(
    'get_expense',
    { description: '支出 1 件(商品・値引き・紐づけた明細データ)。', inputSchema: { id: z.number().int() }, annotations: read },
    ({ id }) => call(`/expenses/${id}`),
  )
  server.registerTool(
    'get_summary',
    { description: `その月の商品カテゴリごとの額・予算・種類(kind: ${KIND_CODES.map((k) => `${k} ${KIND_RULES[k].label}`).join('・')})。合計は返さない。ホームの合計は kind が ${kindsWith('monthly').join('・')} の額の和。`, inputSchema: { month }, annotations: read },
    ({ month }) => call(`/summary?month=${month}`),
  )
  server.registerTool(
    'add_expense',
    {
      description:
        '支出を 1 件足す(レシート画像は付かない)。支払元は list_payment_methods の paidFrom の組(paymentMethod と fromAssetId)から選ぶ(誰の財布か分からなければ楽天カード)。商品ごとに商品カテゴリを付ける。突き合わせの規則は画面と同じに掛かる。clientRequestId が同じ要求は 1 件にしかならないので、送り直すときは同じ値を使う。',
      inputSchema: createBody.omit({ receiptId: true }).shape,
    },
    (args) => call('/expenses', { method: 'POST', json: { ...args, receiptId: null } }),
  )
  server.registerTool(
    'update_expense',
    {
      description: '人が入れた支出を直す(日付・店・支払元・商品・値引きを全部置き換える)。支払元は list_payment_methods の paidFrom の組(paymentMethod と fromAssetId)で渡し、変えないなら get_expense の値をそのまま写す(fromAssetId は省けない)。先に支出を読み、その updatedAt を baseUpdatedAt に渡す(後からほかの人が直していたら 409 changed で断られるので、読み直してやり直す)。明細データから作った支出は set_item_category で商品カテゴリだけ直せる。items は get_expense の items から position と amount を除いた形で渡す(知らない鍵があると断る)。',
      inputSchema: { id: z.number().int(), ...expenseFields },
      // 書くたびに版が進むので、同じ呼び出しの送り直しは 409 changed になる(冪等ではない)
      annotations: { destructiveHint: true, idempotentHint: false },
    },
    ({ id, ...body }) => call(`/expenses/${id}`, { method: 'PUT', json: body }),
  )
  server.registerTool(
    'set_item_category',
    {
      description:
        '商品 1 つの商品カテゴリ(と、渡せば負担)を直す。どの支出(明細データから作った未分類の支出を含む)にも使える。先に支出を読み、その updatedAt を baseUpdatedAt に渡す(後からほかの人が直していたら 409 changed で断られるので、読み直してやり直す)。続けて同じ支出を直すときは、前の応答の updatedAt を渡す。',
      inputSchema: { id: z.number().int().describe('支出の id'), position: z.number().int().describe('商品の位置(1 から)'), ...itemCategoryBody.shape },
      // 書くたびに版が進むので、同じ呼び出しの送り直しは 409 changed になる(冪等ではない)
      annotations: { idempotentHint: false },
    },
    ({ id, position, ...body }) => call(`/expenses/${id}/items/${position}`, { method: 'PATCH', json: body }),
  )
  server.registerTool(
    'delete_expense',
    {
      description:
        '人が入れた支出を取り消す。紐づけていた明細データは紐づけていない状態に戻る。先に支出を読み、その updatedAt を baseUpdatedAt に渡す(後からほかの人が直していたら 409 changed で断られるので、読み直して確かめる)。',
      inputSchema: { id: z.number().int(), ...deleteExpenseQuery.shape },
      annotations: { destructiveHint: true },
    },
    ({ id, baseUpdatedAt }) => call(`/expenses/${id}?${new URLSearchParams({ baseUpdatedAt })}`, { method: 'DELETE' }),
  )
  server.registerTool(
    'import_statement_csv',
    {
      description:
        '楽天カードの明細 CSV(e-NAVI の「明細コピー用 Excel(CSV)」)を取り込む。ファイルの中身を一字も変えずに csv に入れる。' +
        '写し間違いを書く前に止めるため、expectedRows と expectedTotal を、csv を読んで暗算せずに、ファイルからコマンドで数えて渡す。' +
        'ファイルは各欄が二重引用符で囲まれ、店名や額("1,200")にカンマを含むので、カンマで単純に割らず CSV を読める道具(Python の csv など)で読み、額のカンマを除いて足す。' +
        '合わなければ何も書かずに 422(mismatch)になる。同じ月を何度取り込んでも二重にならない。',
      inputSchema: {
        csv: z.string().min(1).describe('CSV ファイルの中身(そのままの文字列)'),
        ...expectedFields,
      },
    },
    async ({ csv, expectedRows, expectedTotal }) => {
      const form = formBody('POST /api/statements', {
        file: new File([csv], 'statement.csv', { type: 'text/csv' }),
        expectedRows: String(expectedRows),
        expectedTotal: String(expectedTotal),
      })
      return call('/statements', { method: 'POST', form })
    },
  )
  return server
}

/** POST /api/mcp。状態を持たない形(要求ごとにサーバーを作る)・JSON で応答する。 */
export function mcpHandler(api: Api) {
  return async (c: Context<AppEnv>) => {
    const server = buildServer(caller(api, c))
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  }
}
