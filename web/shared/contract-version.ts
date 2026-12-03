// 口の契約の版(基盤 §3.2 の表 K・表 KV)。画面は呼び出しごとに見出しで送り、口は違えば 409 で断る(開いたままの古い画面に読み込み直させる)。
// 画面の印があって版の無い呼び出し(版を送る前の画面)は 401 で断る(その画面が知る読み込み直しの道。表 KV の 3 行)。
// 値は契約(shared/contracts/)の入力・FormData の欄・応答の形(JSON Schema。説明の文は除く)の sha256 の頭 12 字。形を変えて値が古いままなら
// test/version-hash.test.ts が落ち、入れる値を出す。端末に残した応答のバージョン(src/lib/query.ts の CACHE_VERSION)も同じ値を使う。
// zod を持たない(画面のバンドルに入れるため。hash はテストが計算する)
export const CONTRACT_VERSION = '35389974c863'
export const CONTRACT_VERSION_HEADER = 'X-Contract-Version'
/** 画面の印(画面は全部の呼び出しに付ける。版を送る前の画面も同じ綴りで付けていた = 表 KV の 3 行の見分け) */
export const SCREEN_MARK_HEADER = 'X-Requested-With'
export const SCREEN_MARK = 'XMLHttpRequest'
/** 口が書き込みを止めている間(基盤 §9.5 の規則 F)、読む口の応答にも付ける見出し。画面はメンテナンスの画面を出す(表 K の K9・K10) */
export const WRITES_FROZEN_HEADER = 'X-Writes-Frozen'
