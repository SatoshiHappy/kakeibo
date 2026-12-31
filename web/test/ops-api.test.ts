// 運用の操作の api(基盤 §9.5 の表 OW の OW7〜OW9)と、DO の中のアプリの入口(DO の fetch = 表 HD の DO の側)
import { env, runInDurableObject } from 'cloudflare:test'
import { assert, describe, expect, it } from 'vitest'
import { transactOk, tx } from '../worker/db/run'
import { insertUser, isDuplicateUserEmail } from '../worker/db/users'
import { recordOp, type Snapshot } from '../worker/db/store'
import { runOpsCron } from '../worker/ops-cron'
import type { Bindings } from '../worker/types'
import { inStore } from './db'

const bindings = env as unknown as Bindings
const file = (householdKey: string, source: Snapshot['head']['source'] = 'blank'): Snapshot => ({
  head: { format: 1, householdKey, migrations: [], sqliteSequence: [], source, codeVersion: 'test', exportedAt: '2026-11-28T00:00:00.000Z', fingerprint: '' },
  schema: [],
  tables: [],
})
const prepare = (name: string, source?: Snapshot['head']['source']) => env.OPS.put(`imports/${name}.json`, JSON.stringify(file(name.split('-')[0] ?? '', source)))
const put = (key: string, body: unknown) => env.OPS.put(key, typeof body === 'string' ? body : JSON.stringify(body))
const exists = async (key: string) => (await env.OPS.head(key)) !== null
async function result(key: string): Promise<Record<string, unknown>> {
  const obj = await env.OPS.get(key)
  assert(obj, `${key} が無い`)
  return obj.json<Record<string, unknown>>()
}
const stub = (name: string) => env.HOUSEHOLD.getByName(name)
/** ops@example.com として api の操作のファイルを 1 つ流し、応答の状態の番号と体を返す */
async function runApi(name: string, file: string, requests: unknown[]) {
  await put(`ops/${name}/${file}.api`, { as: 'ops@example.com', requests })
  await runOpsCron(bindings, false)
  return (await result(`results/${name}/${file}.api.result.json`)).responses as { status: number; body: Record<string, unknown> }[]
}
const addUserRequest = { method: 'POST', path: '/api/ops/users', body: { email: 'ops@example.com', displayName: '運用' } }

describe('表 OW 運用の操作の api', () => {
  it('OW7 一覧の名前でなく出どころが blank でない DO(本番の写しの予行・戻し先)には流さない(api_refused を記録)', async () => {
    await prepare('family-20', 'd1_copy')
    await put('ops/family-20/a.api', { requests: [addUserRequest] })
    await runOpsCron(bindings, false)
    expect(await result('results/family-20/a.api.result.json')).toMatchObject({ kind: 'api', ok: false, error: 'api_refused' })
    expect(await inStore('family-20', 'SELECT count(*) AS n FROM users')).toEqual([{ n: 0 }])
  })

  it('OW8 中身の形が違う(JSON でない・要求が無い・/api/ の外のパス・知らない欄・GET に体)→ 流す前に invalid_api_body を記録して流さない', async () => {
    await prepare('family-21')
    await put('ops/family-21/a.api', 'not json')
    await put('ops/family-21/b.api', { requests: [] })
    await put('ops/family-21/c.api', { requests: [{ method: 'GET', path: 'https://example.com/' }] })
    await put('ops/family-21/d.api', { requests: [addUserRequest], extra: 1 })
    await put('ops/family-21/e.api', { requests: [addUserRequest, { method: 'GET', path: '/api/me', body: {} }] }) // GET に体 = 要求を作れない
    await put('ops/family-21/f.api', { requests: [{ method: 'GET', path: '/api/ops/..%2Fme' }] }) // 運用だけの API の頭の外へ出る書き方
    await runOpsCron(bindings, false)
    for (const f of ['a', 'b', 'c', 'd', 'e', 'f']) expect(await result(`results/family-21/${f}.api.result.json`), f).toMatchObject({ ok: false, error: 'invalid_api_body' })
    expect(await inStore('family-21', 'SELECT count(*) AS n FROM users')).toEqual([{ n: 0 }])
  })

  it('OW9 要求を順に、画面と同じ API の関数で流す(運用だけの API で利用者を足し、その人として書く)。応答と前後の書き出しを結果に置く', async () => {
    await prepare('family-22')
    await put('ops/family-22/a.api', {
      as: 'ops@example.com',
      requests: [addUserRequest, { method: 'GET', path: '/api/me' }, { method: 'POST', path: '/api/item-categories', body: { name: '運用の分', kind: 'variable' } }],
    })
    await runOpsCron(bindings, false)
    const r = await result('results/family-22/a.api.result.json')
    expect(r).toMatchObject({ kind: 'api', ok: true, status: 'done', stoppedAt: null })
    const responses = r.responses as { status: number; body: Record<string, unknown> }[]
    expect(responses.map((x) => x.status)).toEqual([201, 200, 201])
    expect(responses[1]?.body).toMatchObject({ email: 'ops@example.com', displayName: '運用' })
    expect(await inStore('family-22', "SELECT count(*) AS n FROM item_categories WHERE name = '運用の分'")).toEqual([{ n: 1 }])
    expect((r.before as { fingerprint: string }).fingerprint).not.toBe((r.after as { fingerprint: string }).fingerprint)
  })

  it('OW9 2xx でない応答が来たら、その後の要求は流さない(止まった位置を記録。ok: false)。利用者に無い人の画面の API は 403', async () => {
    await prepare('family-23')
    await put('ops/family-23/a.api', {
      as: 'nobody@example.com',
      requests: [{ method: 'GET', path: '/api/me' }, addUserRequest],
    })
    await runOpsCron(bindings, false)
    const r = await result('results/family-23/a.api.result.json')
    expect(r).toMatchObject({ ok: false, status: 'done', stoppedAt: 0 })
    expect((r.responses as { status: number }[]).map((x) => x.status)).toEqual([403])
    expect(await inStore('family-23', 'SELECT count(*) AS n FROM users')).toEqual([{ n: 0 }])
  })

  it('OW9 凍結の間も、一覧の名前でない DO(予行・戻し先)へは全部の要求が流れる(DO の中のアプリの凍結は一覧の名前の DO だけ = 規則 F)', async () => {
    await prepare('family-27')
    await put('ops/family-27/a.api', { as: 'ops@example.com', requests: [addUserRequest, { method: 'POST', path: '/api/item-categories', body: { name: '凍結中', kind: 'variable' } }] })
    await runInDurableObject(stub('family-27'), async (instance) => {
      const store = instance as unknown as { env: Bindings; runOp(key: string): Promise<'busy' | 'ok'> }
      store.env = { ...store.env, WRITES_FROZEN: '1' }
      expect(await store.runOp('ops/family-27/a.api')).toBe('ok')
    })
    const r = await result('results/family-27/a.api.result.json')
    expect(r).toMatchObject({ ok: true })
    expect((r.responses as { status: number }[]).map((x) => x.status)).toEqual([201, 201])
  })

  it('OW9 運用のアプリの中の MCP は、ファイルの as の人として中の API を呼ぶ', async () => {
    await prepare('family-28')
    await put('ops/family-28/a.api', {
      as: 'ops@example.com',
      requests: [addUserRequest, { method: 'POST', path: '/api/mcp', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_item_categories', arguments: {} } } }],
    })
    await runOpsCron(bindings, false)
    const r = await result('results/family-28/a.api.result.json')
    const mcp = (r.responses as { status: number; body: unknown }[])[1]
    assert(mcp)
    expect(mcp.status).toBe(200)
    const content = (mcp.body as { result: { isError?: boolean; content: { text: string }[] } }).result
    expect(content.isError).not.toBe(true)
    expect(JSON.parse(content.content[0]?.text ?? '{}')).toMatchObject({ status: 200 })
  })

  it('OW10 同じ DO のファイルは名前の順に 1 つずつ: 回が重なると、api を流している DO は busy を返し、後のファイルは次の回に流れる(前の api が足した利用者として)', async () => {
    await prepare('family-29')
    await put('ops/family-29/a.api', { requests: [addUserRequest] })
    await put('ops/family-29/b.api', { as: 'ops@example.com', requests: [{ method: 'GET', path: '/api/me' }] })
    await Promise.all([runOpsCron(bindings, false), runOpsCron(bindings, false)])
    await runOpsCron(bindings, false) // 重なった回が回した残り
    expect(await result('results/family-29/a.api.result.json')).toMatchObject({ ok: true })
    expect(await result('results/family-29/b.api.result.json')).toMatchObject({ ok: true })
  })

  it('OW10 DO は運用の操作を 1 つずつ流す: 流している間に来た呼び出しは何もせず busy。OW11 よその名前のキーは op_not_mine。印を立てた後に投げて抜けた後も次の呼び出しは流れる', async () => {
    await prepare('family-32')
    await put('ops/family-32/a.api', { requests: [addUserRequest] })
    await put('ops/family-32/b.export', '')
    // 1 つ目を待たずに 2 つ目を呼ぶ(印は 1 つ目の最初の await の前に立つ)
    const outcomes = await runInDurableObject(stub('family-32'), async (instance) => {
      const store = instance as unknown as { runOp(key: string): Promise<'busy' | 'ok'> }
      const first = store.runOp('ops/family-32/a.api')
      const second = store.runOp('ops/family-32/b.export')
      return [await first, await second]
    })
    expect(outcomes).toEqual(['ok', 'busy'])
    expect(await exists('ops/family-32/b.export')).toBe(true) // busy は何もしない(置いたまま)
    // 投げて抜けた(よその名前のキー)後も、印は外れる
    let thrown = ''
    try {
      await stub('family-32').runOp('ops/family-99/x.export')
    } catch (e) {
      thrown = String(e)
    }
    expect(thrown).toContain('op_not_mine')
    expect(await stub('family-32').runOp('ops/family-32/b.export')).toBe('ok')
    // 印を立てた後に投げた(取り込みファイルが無くて起きられない)後も、印は外れる
    await put('ops/family-33/e.export', '')
    let bootError = ''
    try {
      await stub('family-33').runOp('ops/family-33/e.export')
    } catch (e) {
      bootError = String(e)
    }
    expect(bootError).toContain('import_missing')
    await prepare('family-33')
    expect(await stub('family-33').runOp('ops/family-33/e.export')).toBe('ok')
    // 書き出し(exportNow)も同じ 1 つずつ: 流している最中は busy で投げる
    const exportWhileRunning = await runInDurableObject(stub('family-32'), async (instance) => {
      const store = instance as unknown as { runOp(key: string): Promise<'busy' | 'ok'>; exportNow(): Promise<unknown> }
      await put('ops/family-32/c.export', '')
      const first = store.runOp('ops/family-32/c.export')
      let error = ''
      try {
        await store.exportNow()
      } catch (e) {
        error = String(e)
      }
      await first
      return error
    })
    expect(exportWhileRunning).toContain('busy')
  }, 60_000) // DO を 2 つ起こし、何度も書き出すので重い

  it('OW2 凍結で飛ばす api は、DO が流している最中でも busy でなく ok(Cron は後ろのファイルへ進む = 優先順 OW2 → OW10)', async () => {
    await prepare('family-1')
    await put('ops/family-1/z.export', '')
    await put('ops/family-1/y.api', { requests: [addUserRequest] })
    const outcomes = await runInDurableObject(stub('family-1'), async (instance) => {
      const store = instance as unknown as { env: Bindings; runOp(key: string): Promise<'busy' | 'ok'> }
      store.env = { ...store.env, WRITES_FROZEN: '1' }
      const first = store.runOp('ops/family-1/z.export')
      const second = store.runOp('ops/family-1/y.api')
      return [await first, await second]
    })
    expect(outcomes).toEqual(['ok', 'ok'])
    expect(await exists('ops/family-1/y.api')).toBe(true)
  })

  it('OW9 同じメールの利用者を 2 回足すと 2 つ目は 409 email_taken で止まる(重なりで制約に当たったときも同じ誤りの名前)', async () => {
    await prepare('family-30')
    await put('ops/family-30/a.api', { requests: [addUserRequest, addUserRequest] })
    await runOpsCron(bindings, false)
    const r = await result('results/family-30/a.api.result.json')
    expect(r).toMatchObject({ ok: false, stoppedAt: 1 })
    expect((r.responses as { status: number; body: unknown }[])[1]).toMatchObject({ status: 409, body: { error: 'email_taken' } })
    const duplicate = await runInDurableObject(stub('family-30'), async (_i, state) => {
      try {
        transactOk({ kind: 'store', store: state.storage }, (t) => t.run(insertUser('ops@example.com', '運用', 'x')))
        return false
      } catch (e) {
        return isDuplicateUserEmail(e)
      }
    })
    expect(duplicate).toBe(true)
  })

  it('OW8 パスは 2000 文字まで(2000 は流れ、2001 は形が違う)', async () => {
    await prepare('family-31')
    const path = (n: number) => `/api/me?x=${'a'.repeat(n - '/api/me?x='.length)}`
    await put('ops/family-31/a.api', { requests: [addUserRequest, { method: 'GET', path: path(2000) }] })
    await put('ops/family-31/b.api', { requests: [{ method: 'GET', path: path(2001) }] })
    await runOpsCron(bindings, false)
    expect(await result('results/family-31/a.api.result.json')).toMatchObject({ kind: 'api' })
    expect(await result('results/family-31/a.api.result.json')).not.toMatchObject({ error: 'invalid_api_body' })
    expect(await result('results/family-31/b.api.result.json')).toMatchObject({ ok: false, error: 'invalid_api_body' })
  })

  it('OW4 流す途中で止まった(記録が running のまま)ファイルを置き直しても流し直さず、記録の写しを置く', async () => {
    await prepare('family-24')
    await put('ops/family-24/e.export', '')
    await runOpsCron(bindings, false) // 起こす
    await runInDurableObject(stub('family-24'), (_i, state) =>
      tx(state.storage, (db) => recordOp(db, 'a.api', { kind: 'api', ok: false, error: null, result: { status: 'running' } }, '2026-11-28T00:00:00Z')),
    )
    await put('ops/family-24/a.api', { requests: [addUserRequest] })
    await runOpsCron(bindings, false)
    expect(await result('results/family-24/a.api.result.json')).toMatchObject({ status: 'running' })
    expect(await inStore('family-24', 'SELECT count(*) AS n FROM users')).toEqual([{ n: 0 }])
  })

  it('OW9 Cron の回が重なっても、要求を流すのは 1 回', async () => {
    await prepare('family-25')
    await put('ops/family-25/a.api', { requests: [addUserRequest] })
    await Promise.all([runOpsCron(bindings, false), runOpsCron(bindings, false)])
    expect(await inStore('family-25', 'SELECT count(*) AS n FROM users')).toEqual([{ n: 1 }])
    // 後から来た呼び出しは、流している最中の running の写しを置かない(結果は流し終えた done だけ)
    expect(await result('results/family-25/a.api.result.json')).toMatchObject({ ok: true, status: 'done' })
    expect(await exists('results/family-25/a.api.do_failed.json')).toBe(false)
  })
})

describe('DO の中のアプリの入口(DO の fetch。表 HD の DO の側)', () => {
  it('HD7 見出しの人が DO の users に無い・見出しが無い → 403。HD8 居ても CSRF が外れれば 403。HD9 居れば、その人として画面の API を通す。運用だけの API は fetch に無い(404)', async () => {
    await prepare('family-26')
    await put('ops/family-26/a.api', { requests: [addUserRequest] })
    await runOpsCron(bindings, false)
    const call = (path: string, init: RequestInit = {}) => stub('family-26').fetch(`https://kakeibo.example/api${path}`, init)
    expect((await call('/me')).status).toBe(403)
    expect((await call('/me', { headers: { 'x-kakeibo-user': 'other@example.com' } })).status).toBe(403)
    const me = await call('/me', { headers: { 'x-kakeibo-user': 'OPS@example.com' } })
    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({ email: 'ops@example.com' })
    const ops = await call('/ops/users', {
      method: 'POST',
      headers: { 'x-kakeibo-user': 'ops@example.com', 'content-type': 'application/json', origin: 'https://kakeibo.example' },
      body: JSON.stringify({ email: 'x@example.com', displayName: 'X' }),
    })
    expect(ops.status).toBe(404)
    // HD8: 居る人でも、CSRF の検査が外れる(よその Origin からの form の送信)→ 403
    const csrf = await call('/item-categories', { method: 'POST', headers: { 'x-kakeibo-user': 'ops@example.com', 'content-type': 'text/plain', origin: 'https://evil.example' }, body: '{}' })
    expect(csrf.status).toBe(403)
    expect(await inStore('family-26', "SELECT count(*) AS n FROM users WHERE email = 'x@example.com'")).toEqual([{ n: 0 }])
  })
})

describe('表 ES 特別費を精算済みにする(運用だけの API。データと照合 §1.25)', () => {
  const expense = (key: string, itemCategoryId: number, burden = 'household') => ({
    method: 'POST',
    path: '/api/expenses',
    body: { clientRequestId: key, receiptId: null, occurredOn: '2026-12-06', storeName: '店', paymentMethod: 'rakuten_card', items: [{ name: 'x', itemCategoryId, burden, burdenUserId: null, taxRate: null, baseAmount: 2990 }], adjustments: [] },
  })
  const settle = (body: unknown) => ({ method: 'POST', path: '/api/ops/extra-settlements', body })

  it('ES1・ES2・ES3・ES4 体の形が違えば 400・特別費でない(変動費だけの支出)は 404・既に印があれば 409・特別費に印が無ければ印を付けて 201', async () => {
    const name = 'family-40'
    await prepare(name)
    // 初めの商品カテゴリ: 1 = 食費・14 = 旅行(どちらも変動費)。特別費は負担で選ぶ(表 BD)
    const made = await runApi(name, 'a', [addUserRequest, expense('es-extra', 14, 'extra'), expense('es-variable', 14)])
    expect(made.map((x) => x.status)).toEqual([201, 201, 201])
    const extraId = made[1]?.body.id as number
    const variableId = made[2]?.body.id as number
    // 2xx でない応答の後は流れないので、断られる要求は各ファイルの最後に置く
    expect(await runApi(name, 'b', [settle({ entryId: extraId, settledOn: '2026-12-06' }), settle({ entryId: extraId, settledOn: '2026-12-07' })])).toMatchObject([
      { status: 201, body: { entryId: extraId, settledOn: '2026-12-06' } }, // ES4
      { status: 409, body: { error: 'already_settled' } }, // ES3
    ])
    expect(await inStore(name, 'SELECT entry_id, settled_on FROM extra_settlements')).toEqual([{ entry_id: extraId, settled_on: '2026-12-06' }])
    expect(await runApi(name, 'c', [settle({ entryId: variableId, settledOn: '2026-12-06' })])).toMatchObject([{ status: 404, body: { error: 'not_extra' } }]) // ES2
    expect(await runApi(name, 'd', [settle({ entryId: extraId, settledOn: '2026-02-30' })])).toMatchObject([{ status: 400, body: { error: 'invalid_body' } }]) // ES1 本当に無い日
    expect(await inStore(name, 'SELECT entry_id, settled_on FROM extra_settlements')).toEqual([{ entry_id: extraId, settled_on: '2026-12-06' }])
  }, 60_000) // 運用の操作を 4 回流す(1 回ごとに前後の書き出し)
})

describe('表 UR 利用者の人を替える(運用だけの API。データと照合 §1.2)', () => {
  const change = (id: number, body: unknown) => ({ method: 'PUT', path: `/api/ops/users/${id}`, body })
  const people = (name: string) => inStore(name, 'SELECT id, email, display_name FROM users ORDER BY id')

  it('UR1・UR2・UR3・UR4・UR5・UR6 体の形・居ない人・メールと呼び名の重なりは断って何も変えない。呼び名だけなら通知の宛先は残り、メールも替えると消える。財布の名前は呼び名に合わせ、支出は残る', async () => {
    const name = 'family-41'
    await prepare(name)
    const subscribe = (n: number) => ({ method: 'PUT', path: '/api/push/subscriptions', body: { endpoint: `https://push.example.com/${n}`, keys: { p256dh: 'p', auth: 'a' } } })
    const made = await runApi(name, 'a', [addUserRequest, { method: 'POST', path: '/api/ops/users', body: { email: 'old@example.com', displayName: '前の人' } }, subscribe(1)])
    expect(made.map((x) => x.status)).toEqual([201, 201, 200])
    // 前の人(id 2)として、通知の宛先と支出を入れる
    await put(`ops/${name}/a2.api`, {
      as: 'old@example.com',
      requests: [
        subscribe(2),
        { method: 'POST', path: '/api/expenses', body: { clientRequestId: 'ur', receiptId: null, occurredOn: '2026-12-06', storeName: '店', paymentMethod: 'rakuten_card', items: [{ name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 100 }], adjustments: [] } },
      ],
    })
    await runOpsCron(bindings, false)
    expect(await result(`results/${name}/a2.api.result.json`)).toMatchObject({ ok: true })
    // 2xx でない応答の後は流れないので、断られる要求は 1 つずつ別のファイルに置く(名前の順に同じ回で流れる)
    const refused: [string, unknown, number, string][] = [
      ['b', change(2, { email: 'new@example.com' }), 400, 'invalid_body'], // UR1
      ['c', change(9, { email: 'new@example.com', displayName: '新しい人' }), 404, 'not_found'], // UR2
      ['d', change(2, { email: 'ops@example.com', displayName: '新しい人' }), 409, 'email_taken'], // UR3
      ['e', change(2, { email: 'new@example.com', displayName: '運用' }), 409, 'name_taken'], // UR4
    ]
    const before = await people(name)
    for (const [file, request, status, error] of refused) expect(await runApi(name, file, [request]), file).toMatchObject([{ status, body: { error } }])
    expect(await people(name)).toEqual(before)
    // UR5 呼び名だけ
    expect(await runApi(name, 'f', [change(2, { email: 'old@example.com', displayName: '彼女' })])).toMatchObject([{ status: 200, body: { id: 2 } }])
    expect(await inStore(name, 'SELECT user_id FROM push_subscriptions ORDER BY id')).toEqual([{ user_id: 1 }, { user_id: 2 }])
    expect(await inStore(name, 'SELECT name FROM assets WHERE owner_id = 2')).toEqual([{ name: '彼女の財布' }])
    // UR6 メールも。ほかの人の宛先は残る
    expect(await runApi(name, 'g', [change(2, { email: 'new@example.com', displayName: '彼女' })])).toMatchObject([{ status: 200 }])
    expect(await inStore(name, 'SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: 1 }])
    expect(await people(name)).toEqual([{ id: 1, email: 'ops@example.com', display_name: '運用' }, { id: 2, email: 'new@example.com', display_name: '彼女' }])
    expect(await inStore(name, 'SELECT registered_by FROM entries')).toEqual([{ registered_by: 2 }])
  }, 90_000)
})
