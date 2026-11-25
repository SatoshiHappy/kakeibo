// 口の契約の版(基盤 §3.2 の表 K・表 KV)。画面は呼び出しごとに見出しで送り、口は違えば 409 で断る(開いたままの古い画面に読み込み直させる)。
// 画面の印があって版の無い呼び出し(版を送る前の画面)は 401 で断る(その画面が知る読み込み直しの道。表 KV の 3 行)。
// 契約(shared/contracts/)の入力か応答の形を変えたら上げる。端末に残した応答の版(src/lib/query.ts の CACHE_VERSION)も同じ値を使う。
// zod を持たない(画面の束に入れるため)
export const CONTRACT_VERSION = '12'
export const CONTRACT_VERSION_HEADER = 'X-Contract-Version'
/** 画面の印(画面は全部の呼び出しに付ける。版を送る前の画面も同じ綴りで付けていた = 表 KV の 3 行の見分け) */
export const SCREEN_MARK_HEADER = 'X-Requested-With'
export const SCREEN_MARK = 'XMLHttpRequest'
