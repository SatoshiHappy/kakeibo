// 世帯ごとの SQLite の DO(基盤 §9)。起きる時に表 IM(取り込み)と移行(§9.4)を当て、書き出し(§9.5)を運用のバケットに置く。
// ctx.storage に触れてよいのはこのファイルと db/run.ts の tx だけ、運用のバケット(env.OPS)はこのファイルと Cron の 1 つのファイルだけ(lint)
import { DurableObject } from 'cloudflare:workers'
import { CONTRACT_VERSION } from '../shared/contract-version'
import { nowIso } from '../shared/dates'
import { must } from '../shared/must'
import { MIGRATIONS } from './db/migration-files'
import { tx, type StoreDb } from './db/run'
import { AFTER_IMPORT, afterImportPending, appliedMigrations, applyMigration, clearAfterImport, ensureInternal, importSnapshot, isBlank, metaValue, opRecord, readSnapshot, recordOp, completeOp, fingerprintOf, snapshotSchema, type Snapshot } from './db/store'
import { importRefusal, isListedStore, migrationPlan, parseOpFile, parseStoreName, writesRecords, type HouseholdKey, type OpKind } from './domain/store'
import { writesFrozen, type AppEnv, type Bindings } from './types'
import type { Hono } from 'hono'
import { z } from 'zod'
import { buildApi } from './app'
import { opsEntry, storeEntry } from './auth'
import { STORE_USER_HEADER } from './http/via'
import { deliverTodoNotices, runStockAlerts } from './notify'
import { transactOk } from './db/run'
import { nextTodoNoticeAt } from './db/todos'
import { runRecurring } from './recurring'
import { TODO_LIVE_MESSAGE } from '../shared/todos'

/** ToDo の通知を送れなかった(鍵が無い・投げた)か凍結の間だったときに、次に見るまでの間(ミリ秒)。過ぎた時刻に掛けて投げ続けない */
const TODO_ALARM_RETRY_MS = 15 * 60 * 1000
/** 開いている画面の WebSocket を、つないでから知らせを送り続ける長さ(ミリ秒)。過ぎたものは知らせの時に閉じ、画面がつなぎ直す(入口でログインと家族かを確かめ直す) */
export const LIVE_MAX_MS = 60 * 60 * 1000
/** WebSocket に持たせる値(休止から起きても残る) */
type LiveAttachment = { at: number }
/** 長さを過ぎて閉じるときのコード(画面はどのコードでもつなぎ直し、つながったら読み直す) */
const LIVE_EXPIRED_CODE = 4001

/** 名前ごとに残す書き出しの履歴の数(§9.5。最後の 1 つは消さない) */
const HISTORY_KEEP = 30

const stampOf = (iso: string) => iso.replace(/[:.]/g, '-')
/** 履歴のキーの時刻(ミリ秒まで。キーの文字の順 = 時刻の順にし、古い順に消す並びと戻しの元の見つけ方を崩さない) */
const preciseStamp = () => stampOf(new Date().toISOString())

export type ExportResult = { key: string; fingerprint: string }

/** api の操作のファイルの形(表 OW の OW8。要求は 1〜50 件・パスは /api/ の下・体は JSON の API だけ) */
const apiOpSchema = z.strictObject({
  as: z.email().optional(),
  requests: z
    .array(
      z.strictObject({
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        // パスの部分に .. と符号にした / \ を書かない(運用だけの API の頭 /api/ops/ の外へ出る書き方を断る)
        path: z
          .string()
          .max(2000)
          .regex(/^\/api\/[A-Za-z0-9_\-/?=&%.:]*$/)
          .refine((p) => !/(\.\.|%2f|%5c)/i.test(p.split('?')[0] ?? '')),
        body: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(50),
})
/** api の結果に残す 1 つの応答の体の大きさ(超えたら大きさだけ) */
const RESPONSE_KEEP_BYTES = 20_000
/** 誤りの名前(結果とログに残す。中身 = 家族の記録は誤りの文に入らない) */
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 運用のアプリへの要求の宛先(DO の中だけで使う。外へは出ない) */
const OPS_ORIGIN = 'https://kakeibo-ops.invalid'

/** api のファイルの中身を、流す要求の並びに直す(形が違う・要求を作れない = GET・HEAD に体があるなどは null。流す前に全部作って確かめる) */
function apiRequests(body: string) {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    return null
  }
  const parsed = apiOpSchema.safeParse(json)
  if (!parsed.success) return null
  const { as, requests } = parsed.data
  try {
    return requests.map((r) => {
      // accept は MCP の Streamable HTTP が求める値(ほかの API は JSON を返すので同じでよい)
      const headers: Record<string, string> = { origin: OPS_ORIGIN, accept: 'application/json, text/event-stream' }
      if (as !== undefined) headers[STORE_USER_HEADER] = as
      if (r.body !== undefined) headers['content-type'] = 'application/json'
      const init = { method: r.method, headers, body: r.body === undefined ? undefined : JSON.stringify(r.body) }
      // 流す前に全部作る(作れなければ形が違う = GET の体など)。1 つの要求は 1 回だけ流す
      return { method: r.method, path: r.path, request: new Request(`${OPS_ORIGIN}${r.path}`, init) }
    })
  } catch {
    return null
  }
}

/** 世帯の DO の stub を取る 1 つの関数(置き場所の希望を渡す。DO はできた後に動かない = 基盤 §9.3) */
export const storeStub = (env: Bindings, name: string) => env.HOUSEHOLD.getByName(name, { locationHint: 'apac-ne' })

// 公開するのは fetch・alarm・webSocketClose・runOp・exportNow・runDaily だけ(ほかは # = RPC で呼べない。TS の private は実行の時に効かない)
export class HouseholdStore extends DurableObject<Bindings> {
  readonly #name: string
  readonly #key: HouseholdKey
  #booting: Promise<void> | null = null
  /** 運用の操作を流している最中か(表 OW の OW10。この DO は運用の操作を 1 つずつ流す) */
  #opInProgress = false
  #apiApp: Hono<AppEnv> | undefined
  #opsApiApp: Hono<AppEnv> | undefined
  readonly #db: StoreDb

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    this.#name = must(ctx.id.name, 'DO は名前で取る(getByName)')
    this.#key = must(parseStoreName(this.#name), `DO の名前は <世帯のキー>-<番号>: ${this.#name}`).key
    this.#db = { kind: 'store', store: ctx.storage }
    // 起きたらすぐ取り込みと移行を当てる(終わるまでほかの要求を待たせる)。失敗は ready() を待つ呼び出しが受ける
    this.#ready().catch(() => undefined)
  }

  /** DO の中のアプリ(使う時に 1 回だけ作る。凍結は一覧の名前の DO だけ = 規則 F: 予行・戻し先は凍結の間も走る。一覧の名前でも Worker と runOp が先に止める) */
  get #api() {
    return (this.#apiApp ??= buildApi(storeEntry(this.#db), { frozen: this.#frozen, live: () => this.#acceptLive(), afterTodosWrite: (created) => this.#afterTodosWrite(created) }))
  }
  get #opsApi() {
    return (this.#opsApiApp ??= buildApi(opsEntry(this.#db), { frozen: this.#frozen, ops: true }))
  }
  readonly #frozen = (env: Bindings) => writesFrozen(env) && isListedStore(this.#name)

  /** 運用の操作を 1 つずつ流す(表 OW の OW10)。流している最中なら busy() の値を返す。印は最初の await の前に立て、どの道で抜けても外す */
  async #exclusive<T, B>(busy: () => B, fn: () => Promise<T>): Promise<T | B> {
    if (this.#opInProgress) return busy()
    this.#opInProgress = true
    try {
      await this.#ready()
      return await fn()
    } finally {
      this.#opInProgress = false
    }
  }

  /**
   * 毎日の判定(表 DJ。呼ぶのは Worker の scheduled だけ)。一覧の名前でなければ投げる(DJ2)。凍結でなければ判定の部分を全部流し(投げた部分があっても残りを流す)、
   * 書き出す(運用の操作を流している最中なら書き出さずに記録する = DJ3・DJ6・DJ9)。投げるのは、書き出しの誤り、無ければ最初に投げた部分の誤り
   */
  async runDaily(scheduledTime: number): Promise<void> {
    await this.#ready() // DJ1(起きなければ投げる)
    if (!isListedStore(this.#name)) throw new Error(`daily_not_listed: ${this.#name}`) // DJ2
    const failures: unknown[] = []
    if (!writesFrozen(this.env)) {
      const now = new Date(scheduledTime)
      const parts = await Promise.allSettled([runRecurring(this.env, this.#db, now), runStockAlerts(this.env, this.#db, now)])
      for (const r of parts) {
        if (r.status !== 'rejected') continue
        console.error('daily_part_failed', this.#name, r.reason instanceof Error ? r.reason.message : 'unknown')
        failures.push(r.reason)
      }
    }
    const exported = await this.#exclusive(
      () => 'busy' as const,
      () => this.#writeExport(),
    )
    if (exported === 'busy') console.error('daily_export_busy', this.#name)
    if (failures.length > 0) throw failures[0]
  }

  /** 書き出しを取って運用のバケットに置く(規則 W の export。テストと手順からも呼ぶ)。運用の操作と同じに 1 つずつ(並ぶと latest.json が古い中身で上書きされうる) */
  async exportNow(): Promise<ExportResult> {
    return this.#exclusive(
      () => {
        throw new Error('busy')
      },
      () => this.#writeExport(),
    )
  }

  /**
   * 運用の操作のファイルを 1 つ流す(表 OW。呼ぶのは Cron のファイルだけ = 呼べる名前は呼ぶ側が見る OW1。投げたら呼ぶ側が do_failed を置く = OW6)。この DO は運用の操作を 1 つずつ流す: 流している間に来た呼び出し(Cron の回の重なり)は
   * 何もせず busy を返す(OW10。印は最初の await の前に立て、どの道で抜けても外す)。Cron は busy を受けたら、その名前の残りを次の回に回す
   */
  async runOp(fileKey: string): Promise<'busy' | 'ok'> {
    const dir = `ops/${this.#name}/`
    const file = fileKey.slice(dir.length)
    if (!fileKey.startsWith(dir) || file === '' || file.includes('/')) throw new Error('op_not_mine')
    // OW2 は OW10 より先(優先順。ファイルの名前だけで決まる)。凍結で飛ばすファイルは置いたまま ok を返し、Cron は後ろへ進む
    const { kind, suffix } = parseOpFile(file)
    if (writesFrozen(this.env) && isListedStore(this.#name) && writesRecords(suffix)) return 'ok'
    return this.#exclusive(
      () => 'busy' as const,
      async () => {
        await this.#runOp(dir, file, kind)
        return 'ok' as const
      },
    )
  }

  async #runOp(dir: string, file: string, kind: OpKind | null): Promise<void> {
    const fileKey = `${dir}${file}`
    const obj = await this.env.OPS.get(fileKey)
    if (!obj) return // 前の呼び出しが流してどけた
    const body = await obj.text()
    const resultKey = `results/${this.#name}/${file}`
    const finish = async (content: Record<string, unknown>) => {
      await this.env.OPS.put(`${resultKey}.result.json`, JSON.stringify({ file, ...content }))
      await this.env.OPS.delete(`${resultKey}.do_failed.json`) // 結果は 1 つだけ残す(Cron は結果が無いときだけ do_failed を置く)
      // どけ先に前の同じ名前があれば残す(OW4 で置き直された中身は流していない = どけ先は流した文のまま)
      if ((await this.env.OPS.head(`${dir}done/${file}`)) === null) await this.env.OPS.put(`${dir}done/${file}`, body)
      await this.env.OPS.delete(fileKey)
    }
    if (kind === null) return finish({ ok: false, error: 'invalid_op' }) // OW3(記録しない。中身はファイルの名前だけで決まる)
    if (tx(this.ctx.storage, (db) => opRecord(db, file)) === null) {
      const record = (ok: boolean, error: string | null, result: Record<string, unknown>) =>
        tx(this.ctx.storage, (db) => recordOp(db, file, { kind, ok, error, result }, nowIso()))
      if (kind === 'export') record(true, null, { export: await this.#writeExport() }) // OW5
      else await this.#runApi(file, body, record)
    }
    // OW4 と、流した後: 記録から結果を作る
    const rec = must(
      tx(this.ctx.storage, (db) => opRecord(db, file)),
      '流したか、前に流した記録がある',
    )
    return finish({ kind: rec.kind, ok: rec.ok, error: rec.error, ...rec.result, ranAt: rec.ranAt })
  }

  /**
   * 表 OW の OW7〜OW9(api)。要求ごとに tx が分かれるので、流す前に running の記録を残し、要求を 1 つ流すたびに応答を記録に足す
   * (途中で止まっても、どこまで確定したかが記録に残る。流し直さない)
   */
  async #runApi(file: string, body: string, record: (ok: boolean, error: string | null, result: Record<string, unknown>) => void) {
    const source = tx(this.ctx.storage, (db) => metaValue(db, 'source'))
    if (!isListedStore(this.#name) && source !== 'blank') return record(false, 'api_refused', {}) // OW7
    const requests = apiRequests(body)
    if (requests === null) return record(false, 'invalid_api_body', {}) // OW8(要求を作れない形 = GET の体なども、流す前にここで断る)
    const before = await this.#writeExport()
    record(false, null, { status: 'running', before, responses: [] }) // OW9
    const responses: { method: string; path: string; status: number; body: unknown }[] = []
    let sendError: string | null = null
    let stoppedAt: number | null = null
    // 要求の途中で投げた・途中経過を記録できない(アプリの外の誤り。アプリの中の誤りは 500 の応答)は、そこで止めて status: stopped
    for (const [i, r] of requests.entries()) {
      let res: Response
      try {
        res = await this.#opsApi.fetch(r.request, this.env, this.ctx as unknown as ExecutionContext)
        const json: unknown = await res.json().catch(() => null)
        // 記録の 1 つの値は 2 MB までなので、大きい体は大きさだけを残す(50 件 × 20 KB = 1 MB に収める)
        const size = new TextEncoder().encode(JSON.stringify(json)).length
        responses.push({ method: r.method, path: r.path, status: res.status, body: size > RESPONSE_KEEP_BYTES ? { omittedBytes: size } : json })
      } catch (e) {
        ;[sendError, stoppedAt] = [messageOf(e), i]
        break
      }
      try {
        const progress = { status: 'running', before, responses }
        tx(this.ctx.storage, (db) => completeOp(db, file, false, progress))
      } catch (e) {
        ;[sendError, stoppedAt] = [messageOf(e), i + 1] // 応答を受けた後 = その要求は確定した(止まった位置はその次)
        break
      }
      if (!res.ok) {
        stoppedAt = i // 後の要求は前の要求の結果に依りうるので流さない
        break
      }
    }
    // 後の書き出しが失敗しても、流した結果は記録に残す(誤りの名前も残す)
    let after: ExportResult | null = null
    let afterError: string | null = null
    try {
      after = await this.#writeExport()
    } catch (e) {
      afterError = messageOf(e)
      console.error('ops_api_after_export_failed', this.#name, afterError)
    }
    // stoppedAt = 確定したと言えない最初の要求の位置(2xx でない応答の要求・投げた要求。応答の後に記録できなかったときはその次。その後の要求は流していない)
    const result = { status: sendError === null ? 'done' : 'stopped', before, after, afterError, sendError, responses, stoppedAt }
    tx(this.ctx.storage, (db) => completeOp(db, file, stoppedAt === null, result))
  }

  /** Worker から渡される要求(表 HD の DO の側。S2.5b から本番が通る)。運用だけの API は入れない */
  async fetch(request: Request): Promise<Response> {
    await this.#ready()
    const res = await this.#api.fetch(request, this.env, this.ctx as unknown as ExecutionContext)
    return res
  }

  /**
   * ToDo を書いた後(要求.md「家族の ToDo」): 足したなら時刻の来た通知を送り(今すぐの通知もこの道)、Alarm を次の時刻に掛け直す。開いている画面へ知らせる。
   * 送れなくても書いた ToDo は確定している(応答は変えない)ので、誤りは記録して進む(Alarm が次に拾う)
   */
  async #afterTodosWrite(created: boolean) {
    if (created) {
      try {
        await this.#setTodoAlarm((await deliverTodoNotices(this.env, this.#db, new Date())).next)
      } catch (e) {
        // 送れなくても、間をおいて Alarm がやり直す(送った印は書いていない)
        await this.#retryTodoAlarm(e)
      }
    }
    this.#broadcast()
  }

  /** 送れなかった(鍵が無い・DO が起きられない・投げた)ときに記録し、TODO_ALARM_RETRY_MS 後に Alarm を掛ける。掛けるのに失敗しても投げない(書いた ToDo の応答を 500 にしない) */
  async #retryTodoAlarm(e: unknown) {
    console.error('todo_notice_failed', this.#name, messageOf(e))
    try {
      await this.ctx.storage.setAlarm(Date.now() + TODO_ALARM_RETRY_MS)
    } catch (e2) {
      console.error('todo_alarm_retry_failed', this.#name, messageOf(e2))
    }
  }

  /** ToDo の通知の Alarm(この DO の Alarm は ToDo の通知だけに使う)。まだの通知が無ければ外す。時刻が過ぎていればすぐ走る */
  async #setTodoAlarm(next: string | null) {
    if (next === null) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(Date.parse(next))
  }

  /** 時刻の来た ToDo の通知を送る(Alarm)。凍結の間と送れなかったときは、間をおいて見直す(投げて Cloudflare のやり直しに任せると、回数が尽きたら Alarm が無くなる) */
  async alarm(): Promise<void> {
    let run
    try {
      await this.#ready()
      if (writesFrozen(this.env) && isListedStore(this.#name)) {
        await this.ctx.storage.setAlarm(Date.now() + TODO_ALARM_RETRY_MS)
        return
      }
      run = await deliverTodoNotices(this.env, this.#db, new Date())
      await this.#setTodoAlarm(run.next)
    } catch (e) {
      await this.#retryTodoAlarm(e)
      return
    }
    if (run.notified.length + run.skipped.length > 0) this.#broadcast()
  }

  /** 開いている画面の WebSocket を受ける(休止つき = つないだまま休止でき、休止の間は時間の課金が無い)。入口(利用者の確かめ)はアプリの GET /api/live が先に通す */
  #acceptLive(): Response {
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ at: Date.now() } satisfies LiveAttachment)
    return new Response(null, { status: 101, webSocket: client })
  }

  /**
   * つないでいる全部の画面へ知らせる(閉じかけのものは送れなくても飛ばす)。つないでから LIVE_MAX_MS を過ぎた画面には送らずに閉じる
   * (家族から外した人・ログインを取り消した人の画面に、知らせが届き続けないように。画面はつなぎ直し、入口が確かめ直す)
   */
  #broadcast() {
    const now = Date.now()
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const at = (ws.deserializeAttachment() as LiveAttachment | null)?.at ?? 0
        if (now - at > LIVE_MAX_MS) {
          ws.close(LIVE_EXPIRED_CODE, 'expired')
          continue
        }
        ws.send(TODO_LIVE_MESSAGE)
      } catch {
        // 閉じた画面(次に開いたときに読み直す)
      }
    }
  }

  /** 画面からは何も受けない(知らせは片道)。送ってきたら閉じる(受けるたびに DO が起きて時間の課金が掛かるため) */
  webSocketMessage(ws: WebSocket): void {
    ws.close(1003, 'unexpected_message')
  }

  /** 画面が閉じた: こちらも閉じる(公式の休止つきの例の形) */
  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason)
    else ws.close()
  }

  /**
   * 取り込みと移行を 1 回だけ当てる(表 IM・§9.4)。失敗したら覚えず、次の呼び出しでやり直す。失敗は blockConcurrencyWhile の中で受ける
   * (中で投げると DO ごと作り直され、その失敗を誰も受けない)。呼び出しには同じ誤りを投げ返す
   */
  #ready(): Promise<void> {
    this.#booting ??= this.#bootOnce().catch((e: unknown) => {
      this.#booting = null
      throw e
    })
    return this.#booting
  }

  async #bootOnce() {
    const outcome: { error?: unknown } = {}
    await this.ctx.blockConcurrencyWhile(async () => {
      try {
        await this.#boot()
      } catch (e) {
        outcome.error = e
      }
    })
    if ('error' in outcome) {
      console.error('store_boot_failed', this.#name, outcome.error)
      throw outcome.error
    }
    // ToDo の通知の Alarm を掛け直す(取り込み・移行の後。Alarm は DO と一緒に残るが、取り込んだ記録の通知にはまだ掛かっていない)
    await this.#setTodoAlarm(transactOk(this.#db, (t) => t.first(nextTodoNoticeAt()))?.at ?? null)
  }

  async #boot() {
    const state = tx(this.ctx.storage, (db) => ({ blank: isBlank(db), applied: appliedMigrations(db), afterImport: afterImportPending(db) }))
    const code = MIGRATIONS.map((m) => m.name)
    if (state.blank) return this.#importFromFile(code)
    tx(this.ctx.storage, (db) => ensureInternal(db))
    // 表 IM の IM1
    const plan = migrationPlan(state.applied, code)
    if (plan.kind === 'unknown') {
      console.error('migration_unknown', this.#name)
      throw new Error('migration_unknown')
    }
    // 取り込みは確定したが、その後の書き出し・どけるが済んでいない(前の起動が途中で失敗した)
    if (state.afterImport) await this.#finishImport()
    if (plan.pending.length === 0) return
    // 当てていない移行の一続きの前に 1 回書き出す(戻しの元 = §8.3)。1 ファイル = 1 tx。途中で失敗すると先に当たった分は残る(§9.4)
    await this.#writeExport()
    for (const name of plan.pending) {
      const m = must(
        MIGRATIONS.find((x) => x.name === name),
        '段取りはコードの移行から作る',
      )
      tx(this.ctx.storage, (db) => applyMigration(db, m, nowIso()))
    }
  }

  /** 表 IM の IM2〜IM4(まっさらな DO) */
  async #importFromFile(code: string[]) {
    const fileKey = `imports/${this.#name}.json`
    const obj = await this.env.OPS.get(fileKey)
    if (!obj) throw new Error('import_missing') // IM2(無い。読めないときは get が投げる)
    const text = await obj.text()
    // IM3(形が違う)。JSON の誤りの文はファイルの頭(家族の記録)を含むので、捨てて理由の名前だけにする
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error('import_invalid')
    }
    const parsed = snapshotSchema.safeParse(json)
    if (!parsed.success) throw new Error('import_invalid')
    const refusal = importRefusal(parsed.data.head, this.#key, code)
    if (refusal) throw new Error(refusal) // IM3
    const snap = parsed.data
    tx(this.ctx.storage, (db) => importSnapshot(db, snap, MIGRATIONS.slice(snap.head.migrations.length), nowIso()))
    await this.#finishImport()
  }

  /**
   * 取り込みの後の書き出しと、取り込みファイルをどける(確定の後。残ると、同じ名前がまっさらに戻ったときに古い記録が黙って戻る。
   * 書き出すと名前が backups/ に残る = 次の名前の決め方 §9.3)。途中で失敗しても印が残り、次の起動がやり直す
   */
  async #finishImport() {
    await this.#writeExport()
    // どけ先は取り込んだ時刻(印の値)で決める(やり直しでも同じキー = 写しを増やさない)
    const importedAt = must(
      tx(this.ctx.storage, (db) => metaValue(db, AFTER_IMPORT)),
      '取り込みの tx が印を付けた',
    )
    const fileKey = `imports/${this.#name}.json`
    const obj = await this.env.OPS.get(fileKey)
    if (obj) {
      await this.env.OPS.put(`imports/done/${this.#name}-${stampOf(importedAt)}.json`, await obj.text())
      await this.env.OPS.delete(fileKey)
    }
    tx(this.ctx.storage, (db) => clearAfterImport(db))
  }

  /** 書き出し(§9.5)。指紋が前の履歴と同じなら履歴に置かず、同じ指紋の前の履歴のキーを返す。latest.json は毎回置き直す */
  async #writeExport(): Promise<ExportResult> {
    const body = tx(this.ctx.storage, (db) => readSnapshot(db))
    const fingerprint = await fingerprintOf(body)
    const exportedAt = nowIso()
    const snap: Snapshot = {
      head: {
        format: 1,
        householdKey: this.#key,
        migrations: body.migrations,
        sqliteSequence: body.sqliteSequence,
        source: 'export',
        codeVersion: CONTRACT_VERSION,
        exportedAt,
        fingerprint,
      },
      schema: body.schema,
      tables: body.tables,
    }
    const dir = `backups/${this.#name}/`
    const latestKey = `${dir}latest.json`
    const prev = await this.env.OPS.head(latestKey)
    const prevHistory = prev?.customMetadata?.history
    // 同じ指紋の前の履歴が消えていたら(手の後片付けなど)置き直す(結果のキーが無いファイルを指さない)
    const same =
      prev?.customMetadata?.fingerprint === fingerprint && prevHistory !== undefined && prevHistory.startsWith(dir) && (await this.env.OPS.head(prevHistory)) !== null
    // 履歴のキーは時刻(ミリ秒)と指紋の頭(同じ時刻の違う中身を上書きしない。同じ中身は上で重なりを省く)
    const historyKey = same ? prevHistory : `${dir}${preciseStamp()}-${fingerprint.slice(0, 12)}.json`
    const content = JSON.stringify(snap)
    if (!same) await this.env.OPS.put(historyKey, content)
    await this.env.OPS.put(latestKey, content, { customMetadata: { fingerprint, history: historyKey } })
    if (!same) await this.#prune(dir, latestKey)
    return { key: historyKey, fingerprint }
  }

  /** 履歴を新しい HISTORY_KEEP 個だけ残す(キーは時刻の順に並ぶ) */
  async #prune(dir: string, latestKey: string) {
    const listed = await this.env.OPS.list({ prefix: dir })
    const history = listed.objects
      .map((o) => o.key)
      .filter((k) => k !== latestKey)
      .sort()
    const old = history.slice(0, Math.max(0, history.length - HISTORY_KEEP))
    if (old.length > 0) await this.env.OPS.delete(old)
  }
}
