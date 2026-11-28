// 層の文を流す 1 つの関数(基盤 §8.1)。層の関数は文・束ねる値・結果の行の schema のただのデータ(Query)を返し、
// prepare して流すのはここだけ。何文でも 1 つの batch(= 1 つのトランザクション)で流し、読む文の結果の行は schema に通す
import type { z } from 'zod'
import { must } from '../../shared/must'

/** 読む文。結果の行を schema に通して返す */
export type Read<S extends z.ZodType = z.ZodType> = { kind: 'read'; sql: string; binds: unknown[]; schema: S }
/** 書く文。変えた行の数と、入れた行の id を返す */
export type Write = { kind: 'write'; sql: string; binds: unknown[] }
export type Query = Read | Write
export type WriteMeta = { changes: number; lastRowId: number }

type Result<Q> = Q extends Read<infer S> ? z.output<S>[] : WriteMeta

/** 読む文の定義(read が返す関数)の結果の 1 行の型。行の型を手で書かずにここから取る */
export type RowOf<F> = F extends (...args: never[]) => Read<infer S> ? z.output<S> : never

const registered = new Set<string>()

/** 層に置いた全部の文(文の検査のテストが EXPLAIN を掛ける。モジュールを読み込んだ時に決まる) */
export const allStatements = (): readonly string[] => [...registered]

/** 読む文を定義する。文は定数(実行時の値で変えない)。返す関数は束ねる値を作るだけ */
export function read<S extends z.ZodType, A extends unknown[] = []>(sql: string, schema: S, binds?: (...args: A) => unknown[]) {
  registered.add(sql)
  return (...args: A): Read<S> => ({ kind: 'read', sql, binds: binds ? binds(...args) : [], schema })
}

/** 書く文を定義する。文は定数(実行時の値で変えない)。返す関数は束ねる値を作るだけ */
export function write<A extends unknown[] = []>(sql: string, binds?: (...args: A) => unknown[]) {
  registered.add(sql)
  return (...args: A): Write => ({ kind: 'write', sql, binds: binds ? binds(...args) : [] })
}

/** 文を 1 つの batch で流す。結果は渡した順(読む文 = 行の配列、書く文 = WriteMeta)。途中の文が失敗すると全部が戻る */
export async function run<const Q extends readonly Query[]>(db: D1Database, ...queries: Q): Promise<{ -readonly [K in keyof Q]: Result<Q[K]> }> {
  if (queries.length === 0) return [] as unknown as { -readonly [K in keyof Q]: Result<Q[K]> }
  // read・write で定義した文だけを流す(Query の型が公開なので、{ kind, sql } を手で作った文を実行の時にも断る。read・write を worker/db/ の外で呼ばないのは規約と lint の範囲)
  for (const q of queries) if (!registered.has(q.sql)) throw new Error(`run: 層で定義していない文: ${q.sql.slice(0, 60)}`)
  const results = await db.batch<Record<string, unknown>>(queries.map((q) => db.prepare(q.sql).bind(...q.binds)))
  return queries.map((q, i) => {
    const r = must(results[i], 'batch は文の数だけ結果を返す')
    return q.kind === 'read' ? r.results.map((row) => q.schema.parse(row)) : { changes: r.meta.changes, lastRowId: r.meta.last_row_id }
  }) as { -readonly [K in keyof Q]: Result<Q[K]> }
}

/** 読む文を 1 つ流して全部の行を返す */
export async function all<S extends z.ZodType>(db: D1Database, q: Read<S>): Promise<z.output<S>[]> {
  const [rows] = await run(db, q)
  return rows
}

/** 読む文を 1 つ流して最初の行を返す(無ければ null) */
export async function first<S extends z.ZodType>(db: D1Database, q: Read<S>): Promise<z.output<S> | null> {
  return (await all(db, q))[0] ?? null
}
