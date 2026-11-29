// 結合テストが世帯の DO の表を直接触る道(基盤 §9。S2.5b から本番の要求は DO に届く)。test/db.ts の関数が D1 と同じ呼び方(prepare・bind・all・first・run・batch)で使う。
// 1 回の呼び出し(batch は全部の文)を DO の中の 1 つの tx で流し、終わりに外部キーを確かめる(DO は違反を確定の時に黙って戻すので、D1 と同じく投げて知らせる)
import { env, runInDurableObject } from 'cloudflare:test'
import { tx, type Db, type SqlValue } from '../worker/db/run'
import { checkForeignKeys } from '../worker/db/store'
import { CURRENT_STORES, type HouseholdKey } from '../worker/domain/store'
import { storeStub } from '../worker/household-store'
import type { Bindings } from '../worker/types'

type Stmt = { sql: string; binds: SqlValue[] }
type Result<T> = { results: T[]; meta: { changes: number; last_row_id: number } }

const stubOf = (household: HouseholdKey) => storeStub(env as unknown as Bindings, CURRENT_STORES[household])

function exec(household: HouseholdKey, stmts: Stmt[]): Promise<Result<Record<string, SqlValue>>[]> {
  return runInDurableObject(stubOf(household), (_i, state) =>
    tx(state.storage, (db) => {
      const out = stmts.map((s) => {
        const results = db.query(s.sql, ...s.binds)
        return { results, meta: { changes: db.changes(), last_row_id: db.lastRowId() } }
      })
      checkForeignKeys(db)
      return out
    }),
  )
}

export type StoreStatement = {
  stmt: Stmt
  bind(...binds: SqlValue[]): StoreStatement
  all<T = Record<string, SqlValue>>(): Promise<{ results: T[] }>
  first<T = Record<string, SqlValue>>(): Promise<T | null>
  run(): Promise<Result<never>>
}

/** 世帯の今の DO の表を、D1 と同じ呼び方で触る(テストの準備と確かめだけ) */
export function storeD1(household: HouseholdKey) {
  const statement = (sql: string, binds: SqlValue[]): StoreStatement => ({
    stmt: { sql, binds },
    bind: (...b) => statement(sql, b),
    async all<T>() {
      const [r] = await exec(household, [{ sql, binds }])
      return { results: (r?.results ?? []) as T[] }
    },
    async first<T>() {
      const [r] = await exec(household, [{ sql, binds }])
      return (r?.results[0] as T | undefined) ?? null
    },
    async run() {
      const [r] = await exec(household, [{ sql, binds }])
      return { results: [], meta: r?.meta ?? { changes: 0, last_row_id: 0 } }
    },
  })
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (stmts: StoreStatement[]) => exec(household, stmts.map((s) => s.stmt)),
  }
}

/** 層の関数(毎日の判定・突き合わせ・層の文)を、世帯の今の DO のストレージで呼ぶ(DO のストレージは DO の中でしか使えない) */
type Patchable = { env: Bindings }
/** 世帯の今の DO の環境の値をテストの間だけ差し替える(DO は自分の環境を持つので、Worker に渡す vars は届かない) */
export async function withStoreEnv<T>(vars: Partial<Bindings>, fn: () => Promise<T>, household: HouseholdKey = 'family'): Promise<T> {
  const original = await runInDurableObject(stubOf(household), (instance) => {
    const o = (instance as unknown as Patchable).env
    ;(instance as unknown as Patchable).env = { ...o, ...vars }
    return o
  })
  try {
    return await fn()
  } finally {
    await runInDurableObject(stubOf(household), (instance) => {
      ;(instance as unknown as Patchable).env = original
    })
  }
}

export function withHouseholdDb<T>(fn: (db: Db) => Promise<T> | T, household: HouseholdKey = 'family'): Promise<T> {
  return runInDurableObject(stubOf(household), (_i, state) => fn({ kind: 'store', store: state.storage }))
}
