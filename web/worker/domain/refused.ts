// 表 VR の読み直しの規則(データと照合): 書く batch が、口が読んだ後の変化で断られたら、口は対象を読み直して返し方を決める。
// 無ければ gone(既定は 404。消す口だけ 204 = 求めた結果と同じ)、あれば 409 changed(開き直させる)
import type { Context } from 'hono'
import { all, type Read } from '../db/run'
import type { AppEnv } from '../types'

/** 409 changed(読んだ後にほかの人・処理が書いた。開き直させる) */
export const changed = (c: Context<AppEnv>) => c.json({ error: 'changed' }, 409)

/** 断られた後の応答: 対象(target)を読み直し、無ければ gone、あれば 409 changed */
export async function refusedResponse(c: Context<AppEnv>, target: Read, gone: () => Response = () => c.json({ error: 'not_found' }, 404)): Promise<Response> {
  return (await all(c.var.db, target)).length === 0 ? gone() : changed(c)
}
