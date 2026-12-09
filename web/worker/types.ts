import type { Db } from './db/run'

export type User = {
  id: number
  email: string
  display_name: string
}

// wrangler.jsonc の vars・束縛は worker-configuration.d.ts の Env。秘密(API キー)は `wrangler secret` で入る
// VAPID_PUBLIC_KEY は環境ごとに値が変わるので、wrangler types が出す文字の型(開発の値)でなく string にする。
// HOUSEHOLD_MAP は秘密の値(wrangler types は手元の .dev.vars にあると省略できない string で出す)で、無いこと(表 HD3)を扱うので下で省略できる形にする
export type Bindings = Omit<Env, 'VAPID_PUBLIC_KEY' | 'HOUSEHOLD_MAP'> & {
  VAPID_PUBLIC_KEY: string
  ANTHROPIC_API_KEY?: string
  GOOGLE_GENERATIVE_AI_API_KEY?: string
  // Web Push の VAPID(基盤 §7)。`wrangler secret` だけに置く
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
  // 本番の表を移す間だけ '1'(`wrangler deploy --var WRITES_FROZEN:1`)。書き込みの口と毎日の判定を止める
  WRITES_FROZEN?: string
  // 世帯の対応(メール → 世帯のキーの JSON。基盤 §9.3・表 HD)。`wrangler secret` と `.dev.vars` だけに置く(メールをリポジトリに入れない)
  HOUSEHOLD_MAP?: string
  // エージェント専用の入口で通すメールの一覧(コンマ区切り。表 AG)。`wrangler secret` だけに置く。無ければ誰も通さない(AG3)
  AGENT_EMAILS?: string
}

export const writesFrozen = (env: Pick<Bindings, 'WRITES_FROZEN'>) => env.WRITES_FROZEN === '1'

export type AppEnv = {
  Bindings: Bindings
  // db = ログインした人の世帯の DO のストレージ(auth.ts の storeEntry・opsEntry が入れる。基盤 §9.1)
  // afterTodosWrite = ToDo を書いた後に世帯の DO がすること(doneId = まだ → 完了になった ToDo の完了の通知と、画面への知らせ。buildApi の opts。運用のアプリは何もしない)
  Variables: { user: User; db: Db; afterTodosWrite: (doneId: number | null) => Promise<void> }
}
