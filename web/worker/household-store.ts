// 世帯ごとの SQLite の DO(基盤 §9)。起きる時に表 IM(取り込み)と移行(§9.4)を当て、書き出し(§9.5)を運用のバケットに置く。
// ctx.storage に触れてよいのはこのファイルと db/run.ts の tx だけ、運用のバケット(env.OPS)はこのファイルと Cron の 1 つのファイルだけ(lint)
import { DurableObject } from 'cloudflare:workers'
import { CONTRACT_VERSION } from '../shared/contract-version'
import { nowIso } from '../shared/dates'
import { must } from '../shared/must'
import { MIGRATIONS } from './db/migration-files'
import { tx } from './db/run'
import { AFTER_IMPORT, afterImportPending, appliedMigrations, applyMigration, clearAfterImport, ensureInternal, importSnapshot, isBlank, metaValue, opRecord, readSnapshot, recordOp, snapshotSchema, type Snapshot } from './db/store'
import { importRefusal, isListedStore, migrationPlan, parseOpFile, parseStoreName, writesRecords, type HouseholdKey } from './domain/store'
import { writesFrozen, type Bindings } from './types'

/** 名前ごとに残す書き出しの履歴の数(§9.5。最後の 1 つは消さない) */
const HISTORY_KEEP = 30

const stampOf = (iso: string) => iso.replace(/[:.]/g, '-')
/** 履歴のキーの時刻(ミリ秒まで。キーの文字の順 = 時刻の順にし、古い順に消す並びと戻しの元の見つけ方を崩さない) */
const preciseStamp = () => stampOf(new Date().toISOString())

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export type ExportResult = { key: string; fingerprint: string }

/** 世帯の DO の stub を取る 1 つの関数(置き場所の希望を渡す。DO はできた後に動かない = 基盤 §9.3) */
export const storeStub = (env: Bindings, name: string) => env.HOUSEHOLD.getByName(name, { locationHint: 'apac' })

export class HouseholdStore extends DurableObject<Bindings> {
  private readonly name: string
  private readonly key: HouseholdKey
  private booting: Promise<void> | null = null

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env)
    this.name = must(ctx.id.name, 'DO は名前で取る(getByName)')
    this.key = must(parseStoreName(this.name), `DO の名前は <世帯のキー>-<番号>: ${this.name}`).key
    // 起きたらすぐ取り込みと移行を当てる(終わるまでほかの要求を待たせる)。失敗は ready() を待つ呼び出しが受ける
    this.ready().catch(() => undefined)
  }

  /** 書き出しを取って運用のバケットに置く(規則 W の export。テストと手順からも呼ぶ) */
  async exportNow(): Promise<ExportResult> {
    await this.ready()
    return this.writeExport()
  }

  /**
   * 運用の操作のファイルを 1 つ流す(表 OW の OW2〜OW5)。呼ぶのは Cron のファイルだけ(呼べる名前は呼ぶ側が見る = OW1)。
   * 1 つの操作の正本は記録の表で、結果のファイルはその写し(何度置き直しても同じ中身)。投げたら呼ぶ側が do_failed を置く(OW6)
   */
  async runOp(fileKey: string): Promise<void> {
    await this.ready()
    const dir = `ops/${this.name}/`
    const file = fileKey.slice(dir.length)
    if (!fileKey.startsWith(dir) || file === '' || file.includes('/')) throw new Error('op_not_mine')
    const { kind, suffix } = parseOpFile(file)
    // OW2(Cron も飛ばすが、凍結を出す前に始まった回の呼び出しもここで止める)
    if (writesFrozen(this.env) && isListedStore(this.name) && writesRecords(suffix)) return
    const obj = await this.env.OPS.get(fileKey)
    if (!obj) return // 前の呼び出しが流してどけた
    const body = await obj.text()
    const resultKey = `results/${this.name}/${file}`
    const finish = async (content: Record<string, unknown>) => {
      await this.env.OPS.put(`${resultKey}.result.json`, JSON.stringify({ file, ...content }))
      await this.env.OPS.delete(`${resultKey}.do_failed.json`) // 結果は 1 つだけ残す(Cron は結果が無いときだけ do_failed を置く)
      // どけ先に前の同じ名前があれば残す(OW4 で置き直された中身は流していない = どけ先は流した文のまま)
      if ((await this.env.OPS.head(`${dir}done/${file}`)) === null) await this.env.OPS.put(`${dir}done/${file}`, body)
      await this.env.OPS.delete(fileKey)
    }
    if (kind === null) return finish({ ok: false, error: 'invalid_op' }) // OW3(記録しない。中身はファイルの名前だけで決まる)
    if (tx(this.ctx.storage, (db) => opRecord(db, file)) === null) {
      const exported = await this.writeExport() // OW5
      // 回が重なって先に記録があれば、先の記録を残す(結果は記録を読み直して作る)
      tx(this.ctx.storage, (db) => recordOp(db, file, { kind, ok: true, error: null, result: { export: exported } }, nowIso()))
    }
    // OW4 と、流した後: 記録から結果を作る
    const rec = must(
      tx(this.ctx.storage, (db) => opRecord(db, file)),
      '流したか、前に流した記録がある',
    )
    return finish({ kind: rec.kind, ok: rec.ok, error: rec.error, ...rec.result, ranAt: rec.ranAt })
  }

  /**
   * 取り込みと移行を 1 回だけ当てる(表 IM・§9.4)。失敗したら覚えず、次の呼び出しでやり直す。失敗は blockConcurrencyWhile の中で受ける
   * (中で投げると DO ごと作り直され、その失敗を誰も受けない)。呼び出しには同じ誤りを投げ返す
   */
  private ready(): Promise<void> {
    this.booting ??= this.bootOnce().catch((e: unknown) => {
      this.booting = null
      throw e
    })
    return this.booting
  }

  private async bootOnce() {
    const outcome: { error?: unknown } = {}
    await this.ctx.blockConcurrencyWhile(async () => {
      try {
        await this.boot()
      } catch (e) {
        outcome.error = e
      }
    })
    if ('error' in outcome) {
      console.error('store_boot_failed', this.name, outcome.error)
      throw outcome.error
    }
  }

  private async boot() {
    const state = tx(this.ctx.storage, (db) => ({ blank: isBlank(db), applied: appliedMigrations(db), afterImport: afterImportPending(db) }))
    const code = MIGRATIONS.map((m) => m.name)
    if (state.blank) return this.importFromFile(code)
    tx(this.ctx.storage, (db) => ensureInternal(db))
    // 表 IM の IM1
    const plan = migrationPlan(state.applied, code)
    if (plan.kind === 'unknown') {
      console.error('migration_unknown', this.name)
      throw new Error('migration_unknown')
    }
    // 取り込みは確定したが、その後の書き出し・どけるが済んでいない(前の起動が途中で失敗した)
    if (state.afterImport) await this.finishImport()
    if (plan.pending.length === 0) return
    // 当てていない移行の一続きの前に 1 回書き出す(戻しの元 = §8.3)。1 ファイル = 1 tx。途中で失敗すると先に当たった分は残る(§9.4)
    await this.writeExport()
    for (const name of plan.pending) {
      const m = must(
        MIGRATIONS.find((x) => x.name === name),
        '段取りはコードの移行から作る',
      )
      tx(this.ctx.storage, (db) => applyMigration(db, m, nowIso()))
    }
  }

  /** 表 IM の IM2〜IM4(まっさらな DO) */
  private async importFromFile(code: string[]) {
    const fileKey = `imports/${this.name}.json`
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
    const refusal = importRefusal(parsed.data.head, this.key, code)
    if (refusal) throw new Error(refusal) // IM3
    const snap = parsed.data
    tx(this.ctx.storage, (db) => importSnapshot(db, snap, MIGRATIONS.slice(snap.head.migrations.length), nowIso()))
    await this.finishImport()
  }

  /**
   * 取り込みの後の書き出しと、取り込みファイルをどける(確定の後。残ると、同じ名前がまっさらに戻ったときに古い記録が黙って戻る。
   * 書き出すと名前が backups/ に残る = 次の名前の決め方 §9.3)。途中で失敗しても印が残り、次の起動がやり直す
   */
  private async finishImport() {
    await this.writeExport()
    // どけ先は取り込んだ時刻(印の値)で決める(やり直しでも同じキー = 写しを増やさない)
    const importedAt = must(
      tx(this.ctx.storage, (db) => metaValue(db, AFTER_IMPORT)),
      '取り込みの tx が印を付けた',
    )
    const fileKey = `imports/${this.name}.json`
    const obj = await this.env.OPS.get(fileKey)
    if (obj) {
      await this.env.OPS.put(`imports/done/${this.name}-${stampOf(importedAt)}.json`, await obj.text())
      await this.env.OPS.delete(fileKey)
    }
    tx(this.ctx.storage, (db) => clearAfterImport(db))
  }

  /** 書き出し(§9.5)。指紋が前の履歴と同じなら履歴に置かず、同じ指紋の前の履歴のキーを返す。latest.json は毎回置き直す */
  private async writeExport(): Promise<ExportResult> {
    const body = tx(this.ctx.storage, (db) => readSnapshot(db))
    const fingerprint = await sha256(JSON.stringify(body))
    const exportedAt = nowIso()
    const snap: Snapshot = {
      head: {
        format: 1,
        householdKey: this.key,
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
    const dir = `backups/${this.name}/`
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
    if (!same) await this.prune(dir, latestKey)
    return { key: historyKey, fingerprint }
  }

  /** 履歴を新しい HISTORY_KEEP 個だけ残す(キーは時刻の順に並ぶ) */
  private async prune(dir: string, latestKey: string) {
    const listed = await this.env.OPS.list({ prefix: dir })
    const history = listed.objects
      .map((o) => o.key)
      .filter((k) => k !== latestKey)
      .sort()
    const old = history.slice(0, Math.max(0, history.length - HISTORY_KEEP))
    if (old.length > 0) await this.env.OPS.delete(old)
  }
}
