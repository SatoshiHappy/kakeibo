// 層の文を流す 1 つの関数(基盤 §8.1)。層の関数は文・束ねる値・結果の行の schema のただのデータ(Query)を返し、
// 流すのはここだけ。何文でも 1 つのトランザクションで流し、読む文の結果の行は schema に通す
import type { z } from 'zod'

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
/** 今走っている tx の数(0 か 1。入れ子の禁止 = R2) */
let inTxDepth = 0
/** 始めた tx の数(テストが要求ごとの tx の回数を数える = 基盤 §9.2 の確かめ方 1。本番では読まない) */
let txStarted = 0
export const txStartedForTest = () => txStarted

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

/** 世帯の DO のストレージ(DO の中のアプリが c.var.db に入れる。基盤 §9.1) */
export type StoreDb = { readonly kind: 'store'; readonly store: DurableObjectStorage }
/** 層の文を流す先(世帯の DO のストレージ。2026-11-29 に D1 から切り替えた = 基盤 §9.7) */
export type Db = StoreDb

/**
 * 文を流す。1 回の呼び出し = DO の transactionSync 1 つ(R5: 中の文が 1 つでも投げたら全部を戻し、同じ誤りの文で投げ返す)。
 * 読む文の結果の行を schema に通し、書く文は変えた行の数と INSERT の id を返す
 */
export function run<const Q extends readonly Query[]>(db: Db, ...queries: Q): Promise<{ -readonly [K in keyof Q]: Result<Q[K]> }> {
  // 入れ子の禁止は呼んだ時に同期で投げる(Promise の中で断ると、外の tx の callback が気づかずに確定する)
  if (inTxDepth > 0) nested('run: tx の中で run を呼んだ(tx のハンドルの run を使う。R2)')
  return runAsync(db, queries)
}

async function runAsync<const Q extends readonly Query[]>(db: Db, queries: Q): Promise<{ -readonly [K in keyof Q]: Result<Q[K]> }> {
  if (queries.length === 0) return [] as unknown as { -readonly [K in keyof Q]: Result<Q[K]> }
  checkRegistered(queries)
  return tx(db.store, (t): unknown[] => runIn(t, queries)) as { -readonly [K in keyof Q]: Result<Q[K]> }
}

// ---- 1 つの API の tx(基盤 §9.2 の R2。2026-11-29 = 案 B) ----

/** tx の callback の結果。確定するのは ok: true を返したときだけ(断りの値・例外・Promise は全部戻る) */
export type TxResult<T, E extends string> = { ok: true; value: T } | { ok: false; error: E }
export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })

/** callback が受ける、層の文を流すハンドル(同期。callback が終わると使えない = R1) */
export type Tx = {
  /**
   * 断りの値を作る(断るときはいつもこれで作る)。作った断りを callback が返さずに ok を返すと、包みが投げて全部を戻す
   * (判定の助け手が返した断りの返し忘れで、書いた分が確定するのを防ぐ)
   */
  refuse<E extends string>(error: E): { ok: false; error: E }
  run<const Q extends readonly Query[]>(...queries: Q): { -readonly [K in keyof Q]: Result<Q[K]> }
  all<S extends z.ZodType>(q: Read<S>): z.output<S>[]
  first<S extends z.ZodType>(q: Read<S>): z.output<S> | null
}

/** 断りを tx の外へ運ぶ番兵(この包みの中だけで投げて受ける。業務のコードの catch を通らない) */
class Refused {
  constructor(readonly result: { ok: false; error: string }) {}
}

function checkRegistered(queries: readonly Query[]) {
  // read・write で定義した文だけを流す(Query の型が公開なので、{ kind, sql } を手で作った文を実行の時にも断る。read・write を worker/db/ の外で呼ばないのは規約と lint の範囲)
  for (const q of queries) if (!registered.has(q.sql)) throw new Error(`run: 層で定義していない文: ${q.sql.slice(0, 60)}`)
}

function runIn<const Q extends readonly Query[]>(t: TxDb, queries: Q): { -readonly [K in keyof Q]: Result<Q[K]> } {
  checkRegistered(queries)
  return queries.map((q) => {
    const rows = t.query(q.sql, ...(q.binds as SqlValue[]))
    return q.kind === 'read' ? rows.map((row) => q.schema.parse(row)) : { changes: t.changes(), lastRowId: t.lastRowId() }
  }) as { -readonly [K in keyof Q]: Result<Q[K]> }
}

/**
 * 1 つの API の tx(R2): callback の中で「読む → 判定 → 書く」を同期で行い、結果か断りを返す。
 * 断り(ok: false)を返すと、それまでに書いた分も全部戻して、同じ値を返す。callback の例外は全部戻して同じ誤りで投げ返す
 */
export function transact<T, E extends string>(db: Db, fn: (t: Tx) => TxResult<T, E> extends PromiseLike<unknown> ? never : TxResult<T, E>): TxResult<T, E> {
  try {
    return tx(db.store, (t) => {
      let refused = false
      let failed = false
      const exec = <const Q extends readonly Query[]>(queries: Q) => {
        try {
          return runIn(t, queries)
        } catch (e) {
          failed = true // 文の誤りを callback が受けて ok を返すと、前の文だけが確定する。受けてよいのは断りを返すときだけ
          throw e
        }
      }
      const handle: Tx = {
        refuse: (error) => ((refused = true), { ok: false, error }),
        run: (...queries) => exec(queries),
        all: (q) => exec([q])[0],
        first: (q) => exec([q])[0][0] ?? null,
      }
      const result = fn(handle)
      if (isThenable(result)) throw new Error('transact: callback が Promise を返した(同期で書く。R1)')
      if (!result.ok) throw new Refused(result)
      if (isThenable(result.value)) throw new Error('transact: ok の値が Promise(同期で書く。R1)')
      if (refused) throw new Error('transact: 断りを作ったのに ok を返した(断りの返し忘れ。R2)')
      if (failed) throw new Error('transact: 文の誤りを受けた後に ok を返した(前の文だけが確定する。R2)')
      return result
    })
  } catch (e) {
    if (e instanceof Refused) return e.result as { ok: false; error: E }
    throw e
  }
}

/**
 * 断らない tx(読むだけの API・断りの無い書き込み・まだ移していない呼び手が services を呼ぶ)。callback の値をそのまま返す。
 * 中で t.refuse を作ると transact と同じく投げて戻す(断るなら transact を使う)
 */
export function transactOk<T>(db: Db, fn: (t: Tx) => T extends PromiseLike<unknown> ? never : T): T {
  const r = transact(db, (t) => ok(fn(t)))
  if (!r.ok) throw new Error('transactOk: 起きない(ok だけを返す)')
  return r.value
}

/** 読む文を 1 つ流して全部の行を返す */
export function all<S extends z.ZodType>(db: Db, q: Read<S>): Promise<z.output<S>[]> {
  return run(db, q).then(([rows]) => rows) // run が入れ子を同期で投げる(async にすると Promise に閉じ込める)
}

/** 読む文を 1 つ流して最初の行を返す(無ければ null) */
export function first<S extends z.ZodType>(db: Db, q: Read<S>): Promise<z.output<S> | null> {
  return all(db, q).then((rows) => rows[0] ?? null)
}

// ---- SQLite の DO(基盤 §9.2)。transactionSync を呼ぶのはここだけ(R1) ----

/** DO の SQLite に束ねてよい値(R5: boolean は文字 'true'、object は "[object Object]" で黙って入るので断る。BLOB の列は無い) */
export type SqlValue = string | number | null
export type SqlRow = Record<string, SqlValue>
/** tx の callback が受ける DB のハンドル。callback が終わると使えない(R1) */
export type TxDb = {
  /** 文を流して結果の行を返す(複数の文を 1 つの文字にするのは束ねる値の無い文 = 移行のファイル・器の表を作る文だけで、その行は使わない。手元の写しの tx は束ねる値のある複数の文を断る) */
  query(sql: string, ...binds: SqlValue[]): SqlRow[]
  /** 直前の書く文が変えた行の数(D1 の meta.changes に当たる。DO のカーソルに無いので changes() で取る = R5) */
  changes(): number
  /** 直前の INSERT の id(D1 の meta.last_row_id に当たる) */
  lastRowId(): number
}

/** R5: 束ねてよい値(文字・有限の数・null)だけを通す(手元の写しの tx = scripts/lib/local-store.ts も同じ守りを使う) */
export function checkBind(v: unknown): asserts v is SqlValue {
  if (v === null || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return
  throw new Error(`tx: 束ねられない値(${typeof v})`)
}

export const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  typeof v === 'object' && v !== null && 'then' in v && typeof (v as { then: unknown }).then === 'function'

/**
 * 1 つのトランザクションで DB の仕事をする(R1)。callback は同期で書く: Promise を返すと中で投げて全部を戻す(外で投げると確定済みで戻らない)。
 * callback の中で投げても全部が戻る(R2)。ハンドルは callback が終わると使えない
 */
export function tx<T>(storage: DurableObjectStorage, fn: (db: TxDb) => T extends PromiseLike<unknown> ? never : T): T {
  // 入れ子の禁止(R2): 入れ子の transactionSync の振る舞いに頼らない。callback は同期なので、この数は 1 つの tx の間だけ 1 になる
  if (inTxDepth > 0) nested('tx: tx の中で tx を始めた(R2)')
  inTxDepth++
  txStarted++
  nestedInThisTx = false
  try {
    return txOnce(storage, fn)
  } finally {
    inTxDepth--
  }
}

/** 入れ子を見つけた: 外の tx に印を残してから投げる(投げた誤りが async の関数の Promise に閉じ込められても、外の tx は callback の後に印を見て戻る) */
function nested(message: string): never {
  nestedInThisTx = true
  throw new Error(message)
}
let nestedInThisTx = false


function txOnce<T>(storage: DurableObjectStorage, fn: (db: TxDb) => T): T {
  return storage.transactionSync(() => {
    let open = true
    const guard = () => {
      if (!open) throw new Error('tx: callback の外で DB に触れた(R1)')
    }
    const db: TxDb = {
      query(sql, ...binds) {
        guard()
        binds.forEach(checkBind)
        return storage.sql.exec(sql, ...binds).toArray() as SqlRow[]
      },
      changes: () => (guard(), Number(storage.sql.exec('SELECT changes() AS n').one().n)),
      lastRowId: () => (guard(), Number(storage.sql.exec('SELECT last_insert_rowid() AS n').one().n)),
    }
    try {
      const result = fn(db)
      if (isThenable(result)) throw new Error('tx: callback が Promise を返した(同期で書く。R1)')
      if (nestedInThisTx) throw new Error('tx: callback の中で入れ子の tx・run を呼んだ(R2)')
      return result as T
    } finally {
      open = false
    }
  })
}
