// 運用の操作のファイルの扱い(基盤 §9.5 の規則 W・規則 F・表 OW)。Cron の関数を直に呼ぶ
import { env, runInDurableObject } from 'cloudflare:test'
import { assert, describe, expect, it } from 'vitest'
import { tx } from '../worker/db/run'
import { readSnapshot, type Snapshot } from '../worker/db/store'
import worker from '../worker/index'
import { OPS_CRON, runOpsCron } from '../worker/ops-cron'
import type { Bindings } from '../worker/types'

const bindings = env as unknown as Bindings
const blank = (householdKey: string): Snapshot => ({
  head: { format: 1, householdKey, migrations: [], sqliteSequence: [], source: 'blank', codeVersion: 'test', exportedAt: '2026-11-28T00:00:00.000Z', fingerprint: '' },
  schema: [],
  tables: [],
})
const prepare = (name: string) => env.OPS.put(`imports/${name}.json`, JSON.stringify(blank(name.split('-')[0] ?? '')))
const put = (key: string, body = '') => env.OPS.put(key, body)
const exists = async (key: string) => (await env.OPS.head(key)) !== null
async function result(key: string): Promise<Record<string, unknown>> {
  const obj = await env.OPS.get(key)
  assert(obj, `${key} が無い`)
  return obj.json<Record<string, unknown>>()
}

describe('表 OW 運用の操作のファイル', () => {
  it('OW1 呼べない名前(形が違う・一覧より小さい番号)の DO は呼ばず、ファイルは置いたまま', async () => {
    await put('ops/friend-1/a.export')
    await put('ops/family-0/a.export')
    await runOpsCron(bindings, false)
    expect(await exists('ops/friend-1/a.export')).toBe(true)
    expect(await exists('ops/family-0/a.export')).toBe(true)
    expect(await exists('results/friend-1/a.export.result.json')).toBe(false)
  })

  it('OW2 凍結の間は、一覧の名前の DO の api を流さない(置いたまま)。export は流す', async () => {
    await prepare('family-1')
    await put('ops/family-1/w1.api', '[]')
    await put('ops/family-1/e1.export')
    await runOpsCron(bindings, true)
    expect(await exists('ops/family-1/w1.api')).toBe(true)
    expect(await result('results/family-1/e1.export.result.json')).toMatchObject({ ok: true, kind: 'export' })
    // 凍結が解けたら流れる(中身の形が違うので OW8)
    await runOpsCron(bindings, false)
    expect(await result('results/family-1/w1.api.result.json')).toMatchObject({ kind: 'api', ok: false, error: 'invalid_api_body' })
  })

  it('OW3 ファイルの名前が <id>.<種類> でない(種類が無い・知らない種類 = sql も・id に . がある)→ ファイルの名前ごとの結果に invalid_op を置いてどける。ほかの結果と重ならない', async () => {
    await prepare('family-3')
    await put('ops/family-3/a.export')
    await put('ops/family-3/a.export.do_failed')
    await put('ops/family-3/a.sql', 'DELETE FROM users')
    await put('ops/family-3/a.y.export')
    await put('ops/family-3/nokind')
    await put('ops/family-3/') // フォルダの印(名前が空のキー)は飛ばす
    await runOpsCron(bindings, false)
    expect(await result('results/family-3/a.export.result.json')).toMatchObject({ ok: true })
    for (const f of ['a.export.do_failed', 'a.sql', 'a.y.export', 'nokind']) expect(await result(`results/family-3/${f}.result.json`), f).toMatchObject({ ok: false, error: 'invalid_op' })
    expect(await exists('ops/family-3/done/a.y.export')).toBe(true)
    expect(await exists('ops/family-3/a.y.export')).toBe(false)
    expect(await exists('ops/family-3/')).toBe(true)
    expect(await exists('results/family-3/.do_failed.json')).toBe(false)
  })

  it('OW4 記録済みのファイル → 流さずに、記録から同じ結果を置き直してどける(どけ先は前のまま)', async () => {
    await prepare('family-4')
    await put('ops/family-4/e.export', 'first')
    await runOpsCron(bindings, false)
    const first = await result('results/family-4/e.export.result.json')
    await put('ops/family-4/e.export', 'second')
    await runOpsCron(bindings, false)
    expect(await result('results/family-4/e.export.result.json')).toEqual(first)
    expect(await (await env.OPS.get('ops/family-4/done/e.export'))?.text()).toBe('first')
  })

  it('OW4 Cron の回が重なって同じファイルを 2 回呼んでも、結果は 1 つ(do_failed は付かない)', async () => {
    await prepare('family-9')
    await put('ops/family-9/c.export')
    await Promise.all([runOpsCron(bindings, false), runOpsCron(bindings, false)])
    expect(await result('results/family-9/c.export.result.json')).toMatchObject({ ok: true })
    expect(await exists('results/family-9/c.export.do_failed.json')).toBe(false)
  })

  it('OW5 export → 書き出して、結果に書き出しのキーと指紋を置く', async () => {
    await prepare('family-5')
    await put('ops/family-5/e.export')
    await runOpsCron(bindings, false)
    const r = await result('results/family-5/e.export.result.json')
    expect(r).toMatchObject({ ok: true, kind: 'export' })
    const exported = r.export as { key: string; fingerprint: string }
    expect(await exists(exported.key)).toBe(true)
    expect(await exists('ops/family-5/done/e.export')).toBe(true)
  })

  it('OW5 書き出しは、書き出しに入らない値(BLOB・無限大・2^53 を超える整数・数でない sqlite_sequence)を黙って変えずに投げる', async () => {
    await prepare('family-15')
    await put('ops/family-15/e.export')
    await runOpsCron(bindings, false)
    const errors = await runInDurableObject(env.HOUSEHOLD.getByName('family-15'), (_i, state) =>
      ["INSERT INTO loose (v) VALUES (x'00')", 'INSERT INTO loose (v) VALUES (9e999)', 'INSERT INTO loose (v) VALUES (9007199254740993)', "UPDATE sqlite_sequence SET seq = 'abc'"].map((sql) => {
        try {
          tx(state.storage, (db) => {
            db.query('CREATE TABLE loose (v)')
            db.query(sql)
            readSnapshot(db)
          })
          return 'ok'
        } catch (e) {
          return String(e)
        }
      }),
    )
    expect(errors).toEqual([
      expect.stringContaining('unexportable_value: loose'),
      expect.stringContaining('unexportable_value: loose'),
      expect.stringContaining('unexportable_value: loose'),
      expect.stringContaining('unexportable_value: sqlite_sequence'),
    ])
  })

  it('OW6 DO の呼び出しが投げた(取り込みファイルが無くて起きられない)→ do_failed を置いてどける。直して置き直すと流れ、do_failed は消える', async () => {
    await put('ops/family-8/e.export')
    await runOpsCron(bindings, false)
    expect(await result('results/family-8/e.export.do_failed.json')).toMatchObject({ file: 'e.export', error: expect.stringContaining('import_missing') })
    expect(await exists('ops/family-8/done/e.export')).toBe(true)
    await prepare('family-8')
    await put('ops/family-8/e.export')
    await runOpsCron(bindings, false)
    expect(await result('results/family-8/e.export.result.json')).toMatchObject({ ok: true })
    expect(await exists('results/family-8/e.export.do_failed.json')).toBe(false)
  })
})

describe('運用の操作の Cron の振り分け(worker/index.ts)', () => {
  it('OW2 運用の Cron の時刻で呼ぶと操作のファイルを流す。凍結の版でも export は流し、一覧の名前の api は置いたまま(毎日の判定の凍結の止め方に巻き込まれない)', async () => {
    await prepare('mother-1')
    await put('ops/mother-1/e.export')
    await put('ops/mother-1/w.api', '[]')
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
    const controller = { scheduledTime: Date.parse('2026-11-28T00:03:00Z'), cron: OPS_CRON, noRetry: () => {} } as ScheduledController
    await worker.scheduled(controller, { ...bindings, WRITES_FROZEN: '1' }, ctx)
    await Promise.all(waits)
    expect(await result('results/mother-1/e.export.result.json')).toMatchObject({ ok: true })
    expect(await exists('ops/mother-1/w.api')).toBe(true)
  })

  it('OW2 凍結を出す前に始まった回の呼び出しも、DO が凍結を見て一覧の名前の api を流さない(ファイルも結果もそのまま)', async () => {
    await prepare('family-1')
    await put('ops/family-1/late.api', '[]')
    await runInDurableObject(env.HOUSEHOLD.getByName('family-1'), async (instance) => {
      const store = instance as unknown as { env: Bindings; runOp(key: string): Promise<'busy' | 'ok'> }
      store.env = { ...store.env, WRITES_FROZEN: '1' }
      expect(await store.runOp('ops/family-1/late.api')).toBe('ok') // DO の側の OW2 は ok(Cron は後ろへ進む)
    })
    expect(await exists('ops/family-1/late.api')).toBe(true)
    expect(await exists('results/family-1/late.api.result.json')).toBe(false)
  })
})
