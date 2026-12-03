// 口が書き込みを止めている間(基盤 §9.5 の規則 F)の応答の見出し(画面はメンテナンスを出す = 表 K の K9・K10)
import { WRITES_FROZEN_HEADER } from '../../shared/contract-version'

/** 応答に見出しを付けた写し(体を流す応答・stub が返した応答の見出しは変えられないので、作り直して付ける) */
export function withWritesFrozen(res: Response): Response {
  // WebSocket に切り替えた応答(101)は作り直せない(作り直すと WebSocket が落ちる)ので、そのまま返す
  if (res.webSocket) return res
  const out = new Response(res.body, res)
  out.headers.set(WRITES_FROZEN_HEADER, '1')
  return out
}
