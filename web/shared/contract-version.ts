// 口の契約の版(基盤 §3.2 の表 K・表 KV)。画面は呼び出しごとに見出しで送り、口は違えば 409 で断る(開いたままの古い画面に読み込み直させる)。
// 契約(shared/contracts/)の入力か応答の形を変えたら上げる。端末に残した応答の版(src/lib/query.ts の CACHE_VERSION)も同じ値を使う。
// zod を持たない(画面の束に入れるため)
export const CONTRACT_VERSION = '8'
export const CONTRACT_VERSION_HEADER = 'X-Contract-Version'
