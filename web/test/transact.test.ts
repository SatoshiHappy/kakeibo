// 1 つの API の tx の包み(基盤 §9.2 の R2 = 案 B): 確定するのは ok: true を返したときだけ。断りの値・例外・Promise は全部戻る。入れ子は投げる
import { describe, expect, it } from 'vitest'
import { all, first, ok, run, transact, tx, type Db } from '../worker/db/run'
import { insertUser, userByEmail } from '../worker/db/users'
import { withHouseholdDb } from './store-db'

const NOW = '2026-11-29T00:00:00Z'
let seq = 0
const email = () => `transact-${++seq}@example.com`
const has = (db: Db, e: string) => transact(db, (t) => ok(t.first(userByEmail(e)) !== null))

describe('tx の包み transact(R2)', () => {
  it('ok を返すと、書いた分が確定し、値を返す', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      const r = transact(db, (t) => {
        const [w] = t.run(insertUser(e, e, NOW))
        return ok(w.lastRowId)
      })
      expect(r.ok && r.value > 0).toBe(true)
      expect(has(db, e)).toEqual({ ok: true, value: true })
    })
  })

  it('書いた後に断りを返すと、書いた分も戻り、同じ断りの値を返す', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      const r = transact(db, (t) => {
        t.run(insertUser(e, e, NOW))
        return t.refuse('changed')
      })
      expect(r).toEqual({ ok: false, error: 'changed' })
      expect(has(db, e)).toEqual({ ok: true, value: false })
    })
  })

  it('callback の例外は、書いた分を戻して同じ誤りで投げ返す', async () => {
    const e = email()
    const boom = new Error('boom')
    await withHouseholdDb((db) => {
      expect(() =>
        transact(db, (t) => {
          t.run(insertUser(e, e, NOW))
          throw boom
        }),
      ).toThrow(boom)
      expect(has(db, e)).toEqual({ ok: true, value: false })
    })
  })

  it('callback が Promise を返すと、書いた分を戻して投げる(同期で書く = R1)', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      expect(() =>
        transact(db, ((t: Parameters<Parameters<typeof transact>[1]>[0]) => {
          t.run(insertUser(e, e, NOW))
          return Promise.resolve(ok(1))
        }) as never),
      ).toThrow('Promise')
      expect(has(db, e)).toEqual({ ok: true, value: false })
    })
  })

  it('入れ子は呼んだ時に同期で投げ、外の tx も戻る(tx の中で transact・tx・run・all・first を呼ばない)', async () => {
    const e = email()
    await withHouseholdDb(async (db) => {
      for (const inner of [() => transact(db, () => ok(1)), () => tx(db.store, () => 1), () => void run(db, userByEmail(e)), () => void all(db, userByEmail(e)), () => void first(db, userByEmail(e))]) {
        expect(() =>
          transact(db, (t) => {
            t.run(insertUser(e, e, NOW))
            inner()
            return ok(1)
          }),
        ).toThrow(/tx の中で/)
      }
      expect(has(db, e)).toEqual({ ok: true, value: false })
      // async の関数の中で呼んで Promise に閉じ込められても、外の tx は戻る
      expect(() =>
        transact(db, (t) => {
          t.run(insertUser(e, e, NOW))
          void (async () => run(db, userByEmail(e)))().catch(() => {})
          return ok(1)
        }),
      ).toThrow(/入れ子/)
      expect(has(db, e)).toEqual({ ok: true, value: false })
      // 入れ子で投げた後も、次の tx は始められる
      expect(transact(db, () => ok(2))).toEqual({ ok: true, value: 2 })
    })
  })

  it('断りを作ったのに ok を返すと(判定の助け手の断りの返し忘れ)、投げて戻す', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      expect(() =>
        transact(db, (t) => {
          t.run(insertUser(e, e, NOW))
          void t.refuse('changed') // 返し忘れ
          return ok(1)
        }),
      ).toThrow('返し忘れ')
      expect(has(db, e)).toEqual({ ok: true, value: false })
    })
  })

  it('文の誤りを受けた後に ok を返すと、投げて戻す(受けて断りを返すのは戻る)', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      transact(db, (t) => ok(t.run(insertUser(e, e, NOW))))
      const other = email()
      expect(() =>
        transact(db, (t) => {
          t.run(insertUser(other, other, NOW))
          try {
            t.run(insertUser(e, `${e}-2`, NOW)) // 同じメール = UNIQUE
          } catch {
            // 受けて成功へ進む(誤り)
          }
          return ok(1)
        }),
      ).toThrow('文の誤りを受けた後')
      expect(has(db, other)).toEqual({ ok: true, value: false })
      const r = transact(db, (t) => {
        t.run(insertUser(other, other, NOW))
        try {
          t.run(insertUser(e, `${e}-3`, NOW))
          return ok(1)
        } catch {
          return t.refuse('email_taken')
        }
      })
      expect(r).toEqual({ ok: false, error: 'email_taken' })
      expect(has(db, other)).toEqual({ ok: true, value: false })
    })
  })

  it('ok の値が Promise なら、投げて戻す', async () => {
    const e = email()
    await withHouseholdDb((db) => {
      expect(() =>
        transact(db, (t) => {
          t.run(insertUser(e, e, NOW))
          return ok(Promise.resolve(1))
        }),
      ).toThrow('Promise')
      expect(has(db, e)).toEqual({ ok: true, value: false })
    })
  })
})
