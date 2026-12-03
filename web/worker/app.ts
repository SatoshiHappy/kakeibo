import { Hono, type MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, SCREEN_MARK, SCREEN_MARK_HEADER } from '../shared/contract-version'
import { withWritesFrozen } from './http/frozen'
import { mcpHandler } from './mcp'
import { expenses } from './routes/expenses'
import { expenseForm } from './routes/expenseForm'
import { home } from './routes/home'
import { account } from './routes/account'
import { master } from './routes/master'
import { receipts } from './routes/receipts'
import { celebration } from './routes/celebration'
import { review } from './routes/review'
import { statements } from './routes/statements'
import { push } from './routes/push'
import { recurring } from './routes/recurring'
import { contributions } from './routes/contributions'
import { stock } from './routes/stock'
import { todos } from './routes/todos'
import { ops } from './routes/ops'
import type { AppEnv } from './types'

/**
 * API の束ね(基盤 §9.1)。入口(ログインした人と DB を決める)だけを替えて、DO の入口(Worker の入口 worker/front.ts が渡す見出しと DO のストレージ)と
 * 運用のアプリで同じものを使う。契約の版の照合・凍結・CSRF・ルーターは入口によらず同じ
 */
export function buildApi(entry: MiddlewareHandler<AppEnv>, opts: { frozen: (env: AppEnv['Bindings']) => boolean; ops?: boolean; live?: () => Response; afterTodosWrite?: (created: boolean) => Promise<void> }) {
  const app = new Hono<AppEnv>().basePath('/api')
  const afterTodosWrite = opts.afterTodosWrite ?? (async () => {})

  // 応答の見出し(nosniff・frame の禁止・HSTS など。Hono の既定)。認証より前に掛け、断る応答にも付ける。画面のファイルの見出しは public/_headers
  app.use('*', secureHeaders())
  // すべての /api/* に掛ける。例外の経路を作らない(基盤 §3.1)
  app.use('*', entry)
  app.use('*', async (c, next) => {
    c.set('afterTodosWrite', afterTodosWrite)
    await next()
  })
  // 表 KV: 画面が送った契約の版が口と違えば、書き込みの停止と入力の検査より先に断る(画面は下書きを残して読み込み直す = 表 K の K7)。
  // 画面の印(X-Requested-With)があって版の無い呼び出しは、版を送る前の画面(Service Worker の置き場に残った古い版)。
  // その画面が知る読み込み直しの道は 401 だけなので、401 で断って網から今の版を読ませる(表 K の K2)
  app.use('*', async (c, next) => {
    const version = c.req.header(CONTRACT_VERSION_HEADER)
    if (version === undefined && c.req.header(SCREEN_MARK_HEADER) === SCREEN_MARK) return c.json({ error: 'contract_mismatch' }, 401)
    if (version !== undefined && version !== CONTRACT_VERSION) return c.json({ error: 'contract_mismatch' }, 409)
    await next()
  })
  // 本番の表を移す間(基盤 §9.7 の切り替え)は書き込みを断る。`wrangler deploy --var WRITES_FROZEN:1` で出した版だけ当たる。
  // 読む口(GET)は通し、応答に見出しを付ける(画面はメンテナンスの画面を出す = 表 K の K9・K10)。外の AI の口(POST /api/mcp)は読みの道具も断る(止める間だけなので分けない)
  app.use('*', async (c, next) => {
    if (!opts.frozen(c.env)) return next()
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return withWritesFrozen(c.json({ error: 'writes_frozen' }, 503))
    await next()
    c.res = withWritesFrozen(c.res)
  })

  app.get('/me', (c) => {
    const user = c.get('user')
    return c.json({ id: user.id, email: user.email, displayName: user.display_name })
  })

  // 開いている画面へ ToDo の変わったことを知らせる WebSocket(要求.md「家族の ToDo」のリアルタイム)。受けるのは世帯の DO だけ(運用のアプリには無い)
  app.get('/live', (c) => {
    if (!opts.live) return c.json({ error: 'not_found' }, 404)
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.json({ error: 'upgrade_required' }, 426)
    // ほかのサイトの頁から開かせない(WebSocket の GET は CSRF の検査を通らないので、Origin をここで見る)
    const origin = c.req.header('origin')
    if (origin !== undefined && origin !== new URL(c.req.url).origin) return c.json({ error: 'forbidden' }, 403)
    return opts.live()
  })

  app.route('/receipts', receipts)
  app.route('/expenses', expenses)
  app.route('/statements', statements)
  app.route('/review', review)
  app.route('/stock', stock)
  app.route('/push', push)
  app.route('/recurring', recurring)
  app.route('/contributions', contributions)
  app.route('/celebration', celebration)
  app.route('/home', home)
  app.route('/todos', todos)
  app.route('/account', account)
  app.route('/expense-form', expenseForm)
  app.route('/', master)
  // 運用だけの API は運用のアプリにだけ束ねる(DO の fetch = Worker から渡す要求の道には入れない)
  if (opts.ops) app.route('/ops', ops)
  // Claude Code からの入力の口(基盤 §5)。中から上の API を呼ぶ
  app.post('/mcp', mcpHandler(app))
  // 状態を持たない形なので、POST のほか(待ち受けの GET・終わりの DELETE など)は受けない(MCP の Streamable HTTP の規定どおり 405)
  app.all('/mcp', (c) => c.body(null, 405, { Allow: 'POST' }))

  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse()
    // 中身(要求の値)は出さず、種類だけを記録する(基盤 §4)
    console.error('unhandled', err.name)
    return c.json({ error: 'internal' }, 500)
  })
  return app
}

