// 10 分おきの Cron が運用の操作のファイルを見て、ファイルのある DO だけを呼ぶ(基盤 §9.5 の規則 W・表 OW の OW1・OW2・OW6)。
// 運用のバケットを読み書きできるのは、このファイルと DO のクラスのファイルだけ(lint)
import { nowIso } from '../shared/dates'
import { isCallableStore, isListedStore, parseOpFile, writesRecords } from './domain/store'
import { storeStub } from './household-store'
import type { Bindings } from './types'

/** 運用の操作を流す Cron の時刻(wrangler.jsonc の triggers.crons にも書く。test/households.test.ts が比べる) */
// Cron はこれ 1 つだけ(毎日の判定もこの回が予定の時刻で振り分ける = worker/index.ts・worker/households.ts)
export const OPS_CRON = '3,13,23,33,43,53 * * * *'

/** R2 の一覧を全部のページで読む(1 回の一覧は 1000 件まで) */
async function listAll(env: Bindings, prefix: string) {
  const keys: string[] = []
  const prefixes: string[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await env.OPS.list({ prefix, delimiter: '/', cursor })
    keys.push(...page.objects.map((o) => o.key))
    prefixes.push(...page.delimitedPrefixes)
    if (!page.truncated) return { keys: keys.sort(), prefixes: prefixes.sort() }
    cursor = page.cursor
  }
}

export async function runOpsCron(env: Bindings, frozen: boolean): Promise<void> {
  const { prefixes } = await listAll(env, 'ops/')
  for (const prefix of prefixes) {
    const name = prefix.slice('ops/'.length, -1)
    // 1 つの名前の失敗で、ほかの名前の操作を止めない
    try {
      await runName(env, frozen, name, prefix)
    } catch (e) {
      console.error('ops_name_failed', name, e instanceof Error ? e.message : String(e))
    }
  }
}

async function runName(env: Bindings, frozen: boolean, name: string, prefix: string) {
  // 直下のファイルだけ(done/ は区切りの先。名前が空のキー = フォルダの印は飛ばす)。名前の順に 1 つずつ
  const files = (await listAll(env, prefix)).keys.map((key) => key.slice(prefix.length)).filter((file) => file !== '')
  if (files.length === 0) return
  if (!isCallableStore(name)) {
    console.error('ops_name_not_callable', name) // OW1(ファイルは置いたまま)
    return
  }
  for (const file of files) {
    const key = `${prefix}${file}`
    if (frozen && isListedStore(name) && writesRecords(parseOpFile(file).suffix)) continue // OW2(凍結が解けた後に流れる)
    try {
      // DO が運用の操作を流している最中(回が重なった)なら、この名前の残りは次の回に回す(名前の順を崩さない)
      if ((await storeStub(env, name).runOp(key)) === 'busy') {
        console.error('ops_busy', name, file) // 止まったままなら毎回出る(要求が返らない = 気づく道)
        return
      }
    } catch (e) {
      await markFailed(env, name, prefix, file, e) // OW6
    }
  }
}

/** OW6: 結果のファイルが無ければ do_failed を置き(置いた後に結果ができていれば消す。結果は 1 つだけ残す)、ファイルが直下に残っていればどける(残っていないのは DO が処理を終えた印) */
async function markFailed(env: Bindings, name: string, prefix: string, file: string, e: unknown) {
  const error = e instanceof Error ? e.message : String(e)
  console.error('ops_do_failed', name, file, error)
  const resultKey = `results/${name}/${file}`
  const hasResult = async () => (await env.OPS.head(`${resultKey}.result.json`)) !== null
  if (!(await hasResult())) {
    await env.OPS.put(`${resultKey}.do_failed.json`, JSON.stringify({ file, error, at: nowIso() }))
    // 回が重なり、置く間にほかの回の DO が結果を置いていたら、こちらの do_failed を消す(結果は 1 つだけ残す)
    if (await hasResult()) await env.OPS.delete(`${resultKey}.do_failed.json`)
  }
  const obj = await env.OPS.get(`${prefix}${file}`)
  if (obj) {
    // どけ先に前の同じ名前があれば残す(DO の finish と同じ規則。どけ先は流した文のまま)
    if ((await env.OPS.head(`${prefix}done/${file}`)) === null) await env.OPS.put(`${prefix}done/${file}`, await obj.text())
    await env.OPS.delete(`${prefix}${file}`)
  }
}
