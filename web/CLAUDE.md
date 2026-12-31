# web/ の実装の規約

正本: `../docs/仕様/要求.md`・`../docs/設計/基盤.md`・`../docs/設計/データと照合.md`・見た目は `../docs/仕様/見た目.md`(承認したモックが正。ずれた画面は不正)。見た目.md のモックがまだ無い画面の見本はモック 14 版(生成元 `../docs/work/2026111501_方針検討/outputs/モック_スマホ版_生成.py`)。

## 検査のコマンド(完了の前に全部走らせる)
- `npm test` = 依存の向きの lint の見本(`scripts/check-lint-boundaries.mjs`)→ 表の行の検査 → 見た目のずれの検査(`scripts/check-look.mjs` = 見た目.md §7)→ Worker の結合テスト(`test/`)→ 画面の単体テスト(`src/**/*.test.ts`)
- `npm run typecheck`(`tsc -b`)・`npm run lint`(`oxlint`)
- `npm run e2e` = 開発サーバーを相手にする E2E(`e2e/`。WebKit の 390px・402px)→ 本番のビルドを相手にする E2E(`e2e-preview/`。Service Worker と表 K)。WebKit は WSL に OS のライブラリが要る(入れ済み。入れ直すなら `sudo env "PATH=$PATH" npx playwright install-deps webkit`)
- `npm run e2e:look` = 承認した写真との比べ(`e2e/home.spec.ts` の写真の比べ)だけを Playwright のコンテナ(`mcr.microsoft.com/playwright`。版は `@playwright/test` と同じ)で走らせる。字の描き方は環境で変わるので、写真は手元でも CI(`e2e-look`)でも同じコンテナで撮って比べ、`npm run e2e` では飛ばす(`LOOK_SNAPSHOT` が無いとき)。開発サーバーは手元のものを使う(`--network host`)。写真を撮り直すのは `npm run e2e:look -- --update-snapshots=all`(比べは 1 点ごとの色のずれに甘い(既定 0.2)ので、色相だけの違いは「同じ」とみなされ、`=all` でないと撮り直されない)。Docker の無い所(クラウドのセッション)からは GitHub Actions の `update-look`(main から起こし、入力のブランチにコミットする。その push では CI が走らないので、後に 1 つコミットを push する)。`@playwright/test` を上げたら、package.json の `e2e:look` と `.github/workflows/ci.yml` のコンテナの版も上げる

## 本番のミラー(2026-11-26 ユーザーの決定)
- 家計簿の作業を始めるとき、`~/backups/kakeibo/<今の DO の名前>/` の最新の `do_*.sql`(`failed_` の名前のファイルは数えない = 基盤の表 BK)が 30 日より古い(か無い)世帯があれば、作業の前に `npm run backup:do`(引数なし = 全部の世帯の今の DO)を走らせて報告に書く(作り変えが終わっても取り続けるため)。

## 区切りごとに走らせる検査(2026-11-26 棚卸しのステップ 2 の 4・ステップ 3 の 11)
上の検査に加えて、次の区切りで走らせる(時間がかかるので、変更のたびには走らせない): 機能のまとまりを足し終えたとき(設計の棚卸しと同じ区切り)・置き場の移し替えや作り変えのステップの前と後(前後で比べ、下がれば原因を分けられるように)。測った値は基盤 §8.4 の E4・E5 の行に日付と残す。
- `npm run speed` = 速さの基準(`e2e-speed/`。本番のビルドで 2 回目に開いたとき中身が 500 ms 未満で出るか。基盤 §8.4 の E5)
- `npm run mutation` = 計算だけの関数のミューテーションテスト(検出率 80% 未満で落ちる。基盤 §8.4 の E4)。対象のファイルは `stryker.config.json` の `mutate`。結果の画面は `reports/mutation/`(git に入れない)

## 改修の大きさ(2026-11-26 ユーザーの決定)
- このリポジトリは AI が持ち主として直す。今のコードの形・今の振る舞いを残すことを理由に根本の直しを避けない。検査(npm test・E2E・check:migrate・check:rows)で確かめられ、直る見込みが高ければ、影響の広い作り直し(表の作り直し・置き場の移し替え・口の形の変更)を聞かずに行う。
- 守るのは本番の家族の記録: 表の作り直しは写しを取る(凍結の後の `export` の結果 = §9.5)→ `check:migrate` → 書き込みを止めて当てる手順で、件数と値が前後で同じことを確かめる。記録を消す・意味を変える移行(列を消す・値を書き換える)は先に聞く。
- 全体の CLAUDE.md の「DB スキーマ変更は先に確認」は、このリポジトリでは上の 2 つ目の移行だけに当てる。

## 選んだ部品(途中で変えない。基盤 §2)
| 役目 | 部品 |
|---|---|
| API | Hono(`worker/`)。入力の検査は zod |
| 画面 | React 19 + Vite(`src/`) |
| 画面の行き先 | React Router 7 の `createBrowserRouter`(`src/router.tsx`)。loader・action は使わない(データ取得は TanStack Query だけ) |
| データ取得 | TanStack Query 5。最後の応答を IndexedDB(idb-keyval)に残す(`@tanstack/react-query-persist-client`。`src/lib/query.ts`) |
| グラフ | Recharts |
| Web Push | `@block65/webcrypto-web-push`(`worker/notify.ts`) |
| E2E | Playwright の WebKit(390px・402px。基盤 §6) |
| ミューテーションテスト | StrykerJS(`@stryker-mutator/core`・`vitest-runner`。`stryker.config.json`・`vitest.mutation.config.ts`。基盤 §8.3 のステップ 0)。バージョンを固定する(理由は `stryker.config.json` の `tsconfigFile_comment`)。中の `minimatch`・`qs` は脆弱性の直ったバージョンを `package.json` の `overrides` で入れている(2026-12-10。`minimatch` は Stryker の求める `~10.2.4` に直ったバージョンが無く、`qs` は Stryker の求める `typed-rest-client` `~2.3.0` が 6.15.1 に固定しているため。`minimatch` は Stryker が直ったバージョンを求めるようになったら、`qs` は Stryker が `typed-rest-client` 3 以上を求めるか、2.3 が `qs` の固定を外したら外す) |
| Service Worker | 自前の `public/sw.js`(部品を足さない)。本番のビルドだけで登録する |
| 設定の読み | wrangler の `unstable_readConfig`(`scripts/backup.mjs` の運用のバケットの名前・`vitest.config.ts` の Cron の宣言)。wrangler のバージョンを固定する(上げるときは `npm run backup:do -- <予行の DO の名前>`・`npm test` で確かめる)。`.mjs` のスクリプトが Worker の TS を読むのは Vite の `runnerImport`(`scripts/lib/load.mjs`) |
| 字体 | `@fontsource/noto-sans-jp`・`@fontsource/inter`(同梱。`src/main.tsx` で読む。外のオリジンから読まない) |

## API の呼び方
- 画面から API を呼ぶのは `src/lib/query.ts` の `api.request(key, params, body)`・`api.get(key, params)`(GET。`useQuery` の読み込みの関数や、cache に入れない 1 回の読み)・`useApiQuery(key, params)` だけ。`fetch` を直接書かない(401 の扱い = 基盤の表 K を 1 か所に保つ)。
- 鍵は契約(`shared/contracts/index.ts` の対応表)の「メソッド + パス」(例: `'PUT /api/expenses/:id'`)。パスの中の値と問い合わせの値は `params` で渡す。応答と体の型は契約から取る(`Res<K>`・`Body<K>`。呼ぶ所に自由な型を書かない)。計算の関数が受ける局所の型は、契約の値をそのまま渡せる狭い型にしてよい(渡す所で tsc が契約とのずれを落とす)。読み直しの条件・画像の URL などのパスも `pathOf(key, params)` で作り、`'/api/...'` を手で書かない。口を足す・形を変えるときは契約を先に直す(結合テストの `request` が成功の応答を全部契約に通す。基盤 §8.1)。
- 画面は契約を型だけ読む(`import type`。zod を画面の束に入れない。lint が落とす)。
- 1 つの画面は API 1 回で出す(基盤 §2.3)。足りなければ画面用の口を Worker に足す。
- WebSocket(`GET /api/live`)はサーバーから画面への片道の「読み直しの合図」だけに使い、書き込みの道にしない(Worker と DO の凍結・CSRF・契約のバージョンの検査を通らないため。DO は画面からの文字を受けたら閉じる = `test/todos.test.ts`)。書くのは必ず HTTP の口で。
- 保存は押した時点で画面に出し(`useMutation` の `onMutate` で cache を直す)、失敗したら `onError` で戻して知らせる(基盤 §2.3)。
- `void` で Promise を捨てるのは、reject しない関数(中で受けている)と片付けの関数だけ。reject しうるもの(端末への書き込み・API)は、受けて知らせる所を 1 つ決める(例: 送る前の写真の並びは `src/lib/trayStore.ts` の `change` が受けて状態の `retrying` にし、自動でやり直し、画面はそれを出すだけ = データと照合の表 DW)。
- 保存の後の読み直しは `refetchAfterSave`(`src/lib/query.ts`)で行う。`invalidateQueries` だけだと、最初の読み込みの途中に保存したとき保存の前の内容が出たままになる。
- 口が断る誤り(名前の重なり・配る先の無い外税など)をその場で直させる入力(品物の小窓・確かめて保存)の保存は、応答を待ってから閉じる・移る(誤りは入力の中に出す。データと照合 §4.7)。
- 入力の画面は `api.registerDraftSaver` で、401 の再読み込みの前に下書きを IndexedDB に残す関数を登録する(基盤 §3.2)。
- `shared/contract-version.ts` の `CONTRACT_VERSION` は契約(`shared/contracts/`)の入力・FormData の欄・応答の形の hash。形を変えると `test/version-hash.test.ts` が落ちて入れる値を出すので、それに直す(意味は基盤の表 KV。FormData は `shared/form.ts` の `formBody` で作り、Worker は `worker/http/form.ts` の `readForm` で読む)。
- IndexedDB に Blob を入れない(WebKit の使い捨ての環境で入らない)。写真などは `ArrayBuffer` にして置く(`src/lib/trayStore.ts`)。
- `public/sw.js` の `CACHE` の名前は sw.js の中身の hash。sw.js を変えると `test/version-hash.test.ts` が落ちて入れる値を出すので、それに直す。`/api/*`・`/cdn-cgi/*` と、`_login` の付いた読み込み(表 K)は Service Worker に通させない(基盤 §2.3 の 1)。

## 画面の書き方
- 外のもの(字体・画像・スクリプト)を読み込みに足すときは、`public/_headers` の CSP も直す(本番のビルドの E2E が CSP 付きで走る。基盤 §3.2)。
- 対象のブラウザ: iPhone の Safari 26(ホーム画面に追加したアプリ)。Baseline でない機能は、modern-web-guidance の手引きの代わりの書き方に従う。
- 画面の HTML・CSS・ブラウザ側の JS を書く前に、modern-web-guidance のスキルで手引きを引く。
- 色・字・角丸は `src/styles.css` のトークン(`--bg`・`--fg`・`--c1` など)だけを使う。色を直書きしない(`scripts/check-look.mjs` が落とす)。明暗はライトに固定(見た目.md §2)。index.html の script を変えたら `public/_headers` の CSP の sha256 も変える。
- 見た目.md のモックを承認した画面(今はホーム)は、モックの字の段・角・崩し(波・蛍光ペン・点線・ぷっくり)だけで組む。ずれは `scripts/check-look.mjs` と E2E の「ずれの検知」(押す所の 44px・ボタンの種類・波の数・承認した写真との比べ = `e2e/home.spec.ts-snapshots/`)が落とす。写真を書き換えるのは、利用者が新しいモックを承認したときだけ(コミットの説明に承認の日と言葉を書く)。
- 画面を作る・変えるときは、実装の前に見た目.md §5a「操作の決まり」(足す・直す・決める・やめる・消す・欄を選ぶ)と照らす。ほかの画面に同じ操作があれば、その形と部品(`AddButton`・`Sheet`・`Confirm`)を使う。外れる形にしたいときは、作る前に問いで聞く(2026-12-03 利用者「実装時にキャッチする」)。機械で見られる所は `scripts/check-look.mjs` が落とす
- 入力欄の字は 16px、押す所は 44px 四方以上(`--target-size`)。アイコンだけの押す所には `aria-label`。
- 画面は `src/components/Shell.tsx` の `Screen`・`TopBar`(月を送る帯は `MonthBar`)で組む。下のタブはホーム・撮る・一覧・振込・設定の 5 つ、たまに使うものは設定の画面(基盤 §2.2)。

## 商品カテゴリの種類・入出金の出所
- 種類で扱いが分かれる規則(ホームの合計・予算・グラフ・推移の臨時の列・固定費の 1 行・総計の並び)は、`shared/kinds.ts` の印(表 M)で分ける。`kind === 'variable'` のように種類の名前で分けない。SQL も `kindsWith(...)` を `json_each(?)` で渡す。
- 商品の行を集計・振込・へそくりで分ける値は、商品カテゴリの種類でなく**区分**(家計費の商品なら商品カテゴリの種類、ほかは負担 = `shared/burdens.ts`・データと照合 表 BD)。区分を作るのは `parts.ts` の `classSql`(商品は `CLASS_SQL`、固定費入力の見込みも同じ式)だけで、`COUNTED_SQL` の `kind` 列・`AMOUNT_OF_KINDS_SQL` が使う(読みで `item_categories.kind` を商品の額の行き先に使わない。予算・商品カテゴリの画面は種類のまま)。負担で分かれる画面の規則は `shared/burdens.ts` の印で分ける。
- 出所で扱いが分かれる規則(人の支出か・未登録の支出か)は、`shared/origins.ts` の印で分ける(`origin === 'person'` と書かない)。SQL は `parts.ts` の `BY_PERSON_ORIGINS`・`STANDS_FOR_ROW_ORIGINS` を `origin IN ${...}` で埋める(印の表から作る定数)。その出所で作る・紐づける文は出所の値を書いてよい。
- `shared/` は画面と口の両方が読む。置くのは依存を持たない計算と、`shared/contracts/` の口の契約(zod の schema)と、契約の版の定数 `shared/contract-version.ts`(zod を持たない = 画面が値で読む)だけ(基盤 §8.1)。

## 世帯(基盤 §3.3)
- 世帯ごとに SQLite の DO(`HouseholdStore`)を 1 つ持つ。今の DO の名前は `worker/domain/store.ts` の `CURRENT_STORES`、世帯の一覧(キー → 毎日の判定の時刻(UTC の時:分)。Cron は運用の操作の 1 つ(`triggers.crons`)だけで、その回の予定の時刻で世帯を振り分ける。時刻が Cron の回る分か・重ならないかは `test/households.test.ts` が落とす)は `worker/households.ts` の `HOUSEHOLDS` だけ。ログインした人の世帯は秘密の値 `HOUSEHOLD_MAP`(Worker の入口 `worker/front.ts` = 基盤の表 HD。作り直すのは `npm run household-map`。入れるのは `-- --put` = 秘密を入れるので先に聞く)。
- 口は DO の中の入口(`worker/auth.ts` の `storeEntry`)が渡す `c.var.db` だけを使う。毎日の判定は DO の `runDaily`(表 DJ)。D1 の束縛は 2026-11-30 に外した(D1 そのものは消すまで残る。ID は `../docs/運用/本番の手順.md`)。services・突き合わせの関数は呼び手の tx のハンドル `Tx` を引数で受ける(`env` から DB を取らない)。
- 移行は DO が起きるときに当てる(表 IM。テストは `test/apply-migrations.ts` が一覧の全部の今の DO に空の取り込みファイルを置く)。世帯を足すときは `npm run dev:setup` を走らせ、落ちる検査(`test/households.test.ts`・`test/store.unit.test.ts`・型)に従って足す。本番の写しの確かめ(`check:migrate`・`check:rows`)も世帯ごとに、世帯ごとの写し(下の「Worker の SQL」の check:migrate の行と同じ写し)を 1 つずつ渡して走らせる。

## Worker の置き場と依存の向き(2026-11-26。基盤 §8.1)
| 置き場 | 置くもの | 読んでよい先 |
|---|---|---|
| `worker/routes/` | Hono のルーターだけ(1 ファイル = `new Hono` 1 つ)。入力の検査・HTTP の応答への写し。`ops.ts` は運用だけの API(運用のアプリにだけ束ねる。画面の契約に入れない = 基盤 §9.5) | `services`・`http`・`domain`・`db`・`ai`・`shared` |
| `worker/` 直下 | 入口(`index.ts`・`app.ts` = ルーターを束ねる唯一の所・`auth.ts` = Worker・DO・運用のアプリの入口。`/api/ops/*` だけ利用者を要らない)・`mcp.ts`・`households.ts`・毎日の判定(`recurring.ts`・`notify.ts`)・世帯の DO のクラス(`household-store.ts`)・運用の操作の Cron(`ops-cron.ts`)・型(`types.ts`。どこからも `import type` で読んでよい)。DO のストレージ・運用のバケット・DO の stub に触れてよい所は lint が落とす(基盤 §9) | `routes`(`app.ts` だけ)・`services`・`http`・`domain`・`db`・`shared` |
| `worker/http/` | ルーターが使う HTTP の部品(Context・FormData を受ける。`form.ts`・`via.ts`) | `db`・`shared` |
| `worker/services/` | 2 つ以上の API・入口が使う「DB のレイヤーの読みを束ねて流し、計算に渡す」関数。呼び手の tx のハンドル(`Tx`。`worker/db/run.ts`)を受ける同期の関数で、データか書く文(`Write[]`)を返す(自分で tx を始めない)。Context と Hono を受けない | `domain`・`db`・`shared` |
| `worker/domain/` | 計算だけ(D1・Context・`env` に触れない。ミューテーションテストの対象) | `shared`(DB のレイヤーの行の型は `import type` で可) |
| `shared/dates.ts` | 日付の基礎(今の時刻・日本時間の日付・月と日の足し算)。画面と Worker の両方がここだけを使う(写さない。請求月の推定・月末への丸めのような規則は使う所に置く) | — |
| `worker/db/` | SQL(下の「Worker の SQL」) | `shared` |
| `worker/ai/` | 外の AI を呼ぶ部品(レシートの読み取り)。読んでよいのはルーターと入口 | `shared` |
- 向きは lint(`.oxlintrc.json` の置き場ごとの `no-restricted-imports`。1 つのファイルに同じ規則の override を 2 つ当てない = 後の override が前を置き換える)が落とし、`npm test` の最初のステップが違反の見本で lint が効いていることを確かめる(置き場を足したら見本も足す)。
- 1 つの API だけが使う読みと計算は、そのルーターのファイルに置いてよい。2 つ目の API・入口が使うようになったら `services/`(計算だけなら `domain/`)へ移す(ルーターのファイルから export して読ませない)。

## Worker の SQL
- SQL を書くのは `worker/db/` だけ。世帯の DO に流すのは `worker/db/run.ts` だけで、読む文の結果の行を schema に通す(lint の `no-restricted-properties` が `run.ts` の外の `.prepare`・`.batch`・`.exec`・`.store` を落とす。基盤 §8.1・§9.2)。
- 1 つの API の DB の仕事は tx 1 回(基盤 §9.2 の R1・R2。2026-11-29 S2.5c): 入力を読む(`await`)→ `transact(c.var.db, (t) => …)` か `transactOk(c.var.db, (t) => …)` を 1 回 → 応答。callback は同期で、中は「読む(`t.first`・`t.all`・`t.run`)→ 判定 → 書く(`t.run`)」。HTTP の応答・Context・外を待つ仕事(R2 の画像・外の AI・Web Push)は tx の外(外を待つ API = R3 は「tx → 待つ → tx」で、後の tx は頭で相手を読み直して照らす)。tx の中で tx・`run`・`all`・`first` を呼ぶと投げる。
  - 断る API は `transact`: 断りは `return t.refuse('コード')`(誤りのコードだけ。状態の番号への写しはルーターの `STATUS` の表)、成功は `return ok(値)`。確定するのは `ok` だけで、書いた後に断っても全部戻る(包みが戻す。API ごとの「戻る」のテストは書かない)。断らない API は `transactOk`(値をそのまま返す)。
  - 断りは読みで判定する(読んだ値で確かめてから書く)。書く文に版・読んだ値の照らし(`WHERE updated_at = ?`・断るための NULL の文)を入れない・`catch` して応答に写さない・読み直し・やり直しをしない(読みから書きまでに割り込みは無い)。断りの正本が制約・トリガーにあるもの(名前の重なり・決まった商品カテゴリ・外部キー)は、callback の中で層の述語(`isDuplicateItemCategoryName` など)で受けてすぐ `t.refuse` を返す。それ以外の文の誤りは受けない(投げて tx ごと戻し 500。受けて `ok` を返すと包みが投げる)。
  - 判定の助け手は `t` を受けて、断るなら `t.refuse(…)`、通るなら `null` か後の書き込みが使う値を返す(呼び手は `if (refused) return refused`)。書くだけの関数は断らない。
  - 確かめ: `test/tx-count.test.ts` が契約の全部のキーと毎日の判定の固定費入力の本体の tx の回数(0 か 1。R3 = レシートの送信・読み取り・ToDo の通知は数えない)を確かめる。API を足したら、そこに期待の値と呼び方を足す。読みと書きが 1 回の tx になって起きなくなった表の行は「起きない」と書き、同じファイルの題に行の番号を書く。
- 層の関数は `read(文, 行の schema, 束ねる値を作る関数)`・`write(文, 束ねる値を作る関数)` で定義し、文・束ねる値・schema のただのデータを返す。口・突き合わせ・Cron はそれを集めて `t.run(...)` に渡す(tx の外で文を流す関数は無い)。行の型は手で書かず、schema(`z.strictObject`。列の型は `worker/db/columns.ts`)から取る(`RowOf<typeof 読む文>`)。
- 文は定数(実行時の値で文を変えない)。有無で変わる条件は束ねる値で分ける(`? IS NULL OR …`)。同じ batch で前の文が入れた行も既にある行も、自然な鍵の副問い合わせ(`worker/db/parts.ts` の `ENTRY_BY_KEY`・`ROW_BY_KEY` など)で引く。
- 置き場: 書く文(INSERT・UPDATE・DELETE)は書く表のファイル `worker/db/<表>.ts`。読む文は、文の中(副問い合わせを含む)に出る表が 1 つならその表のファイル、2 つ以上なら `worker/db/reads/<使う口・処理のファイル名>.ts`(2 つ以上の口が使う読みは、その 1 つのファイルに置き、ほかの口はそれを読む)。ファイルをまたいで埋める部品は `worker/db/parts.ts`。同じファイルに入る同じ文(空白の違いだけ)は 1 つにする。
- 写しを作らない: 商品の額を足すのは `parts.ts` の額の部品だけ: 「支出の額」(`AMOUNT_SQL` = 1 件の支出の商品の額の和。商品カテゴリごとの内訳は `AMOUNT_BY_CATEGORY_SQL`、負担ごとの内訳は `AMOUNT_BY_BURDEN_SQL`、区分ごとの和は `AMOUNT_OF_KINDS_SQL`)と「数える額」(`COUNTED_SQL` = 月の合計・予算残・へそくり・推移・総計・上乗せが足す商品の行。`kind` 列は区分)。効く予算は `BUDGET_SQL`(月を束ねる値で渡す)・`BUDGET_OF_MONTH_SQL`(月を並べる読みの列で渡す)だけ(効く行の月は `BUDGET_FROM_SQL`。どれも `parts.ts` の同じ式。JS に効く予算の規則を写さない)。支出と商品を作る文は出所によらず `insertExpense`・`insertItem` の 1 つずつ(列を足すときはそこだけ。基盤 §8.4 の E3)。突き合わせの定義も 1 つずつ(棚卸し C-1): 自由な人の支出 = `FREE_PERSON_EXPENSE_SQL`・自由な明細データ = `FREE_STATEMENT_ROW_SQL`(未登録の支出の id = `UNREGISTERED_EXPENSE_OF_ROW_SQL`)・明細データとの差 = `DIFF_SQL`(どれも `parts.ts`。API の JS は読んだ列を使い、条件を引き直さない。`test/statements.test.ts` が部品の外の SQL の写しの典型の書き方を落とす。JS での引き直しはレビューで守る)、候補の条件 = `domain/match.ts` の `couldBeSamePurchase`、日の幅 = `matchWindowDays`。
- 作った行の id は、INSERT の結果の `lastRowId`(`t.run` の中の位置で受ける)から取る。書いた後の値が要るなら同じ tx の中で読む(`t.run` の最後に読む文を置く)。
- 既にある支出を消す・書き換える文の直前には、同じ条件で前の内容を残す文(`worker/db/entry_history.ts` の `insertHistory`・`insertOrphanHistory`)を置く(データと照合 §1.21・表 EH。2026-11-26 ユーザーの決定。入口とした人は `worker/http/via.ts` の `historyBy`、自動の突き合わせは `system`)。支出を消す・書き換える文を足すときも同じ。
- 入出金の表(`entries`)は支出・収入・資金移動を持つ。支出として読む文は `kind = 'expense'` で絞る(収入・資金移動を支出の一覧・集計・突き合わせに混ぜない = 基盤 §8.4 の E7。`test/home.test.ts` が確かめる)。制約の誤りの文で表の名前を見る判定は層に置く(`isDuplicateItemCategoryName` など)。
- 表を作り直す移行を足したら、本番の写しで前後を比べる: `MIGRATE_BACKUP=<写しの .json> npm run check:migrate`(写し = 凍結の後に `export` を置き、その結果が指す書き出しを落としたもの = 基盤 §9.5・手順は `../docs/運用/本番の手順.md` の「表を作り直す移行を出すとき」。毎日のミラーの `do_*.json` は使わない(凍結の前の中身でありうる))(`scripts/migrate.check.mjs`。写しは DO と同じ取り込みで戻し、移行も DO と同じ関数で当てる = `scripts/lib/local-store.ts`。確かめの一覧は `scripts/lib/migrate-checks.ts` を移行ごとに書き直す = 一緒に確かめる続きの移行 `MIGRATIONS`(テーブルの作り直しの「作って写す」と「古いテーブルを落とす」の組など)を当て済みの写しと、一覧に無い後の移行が残る写しには比べずに止まり、それより前の残りの移行は先に当ててから数える。比べの本体 `scripts/lib/migrate-compare.ts` は合成の写しで壊した移行を落とすことを npm test で確かめる。本番の写しは npm test に入れない)。 本番の写しに無い行の形は、合成の写し `scripts/fixtures/ledger-before-0004.sql`・`ledger-before-0010.sql`(移行の前の形の D1 の写し。家族の記録を使わない。`.sql` は `d1_copy` に直して通す = `scripts/lib/local-store.test.ts` が npm test で確かめる)を同じ `MIGRATE_BACKUP`・`ROWS_BACKUP` に渡して通す(移行の前の形の写しを足すときは同じ所に置く)。
- 文の検査: `test/statements.test.ts` が層の全部の文に、移行を当てた世帯の DO で `EXPLAIN` を掛ける(表・列の名前と値の数の誤りを落とす)。文の中の文字に `?` を書かない(値の数を `?` で数えるため)。
- 行の schema を変えたら、本番の写しで確かめる: `ROWS_BACKUP=<写しの .json(check:migrate と同じ写し)> npm run check:rows`(`scripts/rows.check.ts`。本番の写しは家族の記録なので npm test に入れない)。
- 世帯の DO の器(`worker/db/store.ts`。基盤 §9.4・§9.5)だけは、`read`・`write` の層を通さず `tx` のハンドルで文を直に流す: 書き出し・取り込みは全部の表に同じ仕事をするので表の名前と列から文を作り(表ごとの定数の文にできない)、器の表(`_kakeibo_migrations`・`_kakeibo_meta`・`_kakeibo_ops` の 3 つ)の文と移行のファイルもここに置く(器は家族の記録の表の外で、API が読む層ではない)。行は層の schema に通さず、書き出しの形の schema = `snapshotSchema` で確かめる。ほかの文はこの例外に入れない。
- 長さの変わる配列は `json_each(?)` で 1 つの値として渡す(`IN (?,?,…)` を組み立てない。D1 は 1 つの文に束ねる値が 100 まで = https://developers.cloudflare.com/d1/platform/limits/ )。

## 型で表せない不変条件(2026-11-28。計画 S2)
- 型の検査は全部の tsconfig で `noUncheckedIndexedAccess`(配列の添字・`Record` の引きは `T | undefined`)。lint は `--deny-warnings`(警告も落とす)。
- `!`(non-null assertion)は書かない(lint の `typescript/no-non-null-assertion` が落とす)。無いことが起きうるなら、その場で扱う(404・飛ばす・断る)。起きないなら、まず型で表す(長さを確かめた行はタプル = `statement-csv.ts` の `Cells`、写真のまとまりは空でない配列 = `tray.ts` の `PhotoGroup`、`filter` は型ガード、取り出してから確かめる = `const [x] = xs; if (!x) …`)。型で表すと契約・部品の形を変えることになる不変条件(同じ関数で作った Map を引く・集計の読みは 1 行を返す・batch は文の数だけ結果を返す・画面の種類で決まる応答の欄・ライブラリが渡す値)だけ `must(値, '起きない理由')`(`shared/must.ts`)で確かめる(破れたら黙って undefined を流さずに投げる)。描くたびに通る所(並びの配り・グラフ)で 1 つの行が欠けうるなら、`must` で全体を止めずに、その行を飛ばして記録する(`trayStore.ts` の `tray_photo_without_data`)。
- テスト(`test/`・`e2e*/`・`*.test.ts`)は `!` を許す(lint の override。値が無ければ確かめ自体が落ちるため)。新しく書くテストは、確かめに `?.`、次の手順の入力に使う値に vitest の `assert(値)`(型を絞る)を使う。

## テスト
- 業務の規則は API 側に置き、`test/` の結合テストで守る(`@cloudflare/vitest-plugin`)。
- 画面が応答から作る規則(表 G・表 H など)は、計算だけの関数にして `src/**/*.test.ts` で通す(DOM を使わない)。
- 結合テストの準備と確かめは口(`request`)で行い、表を直接触らない(D1 の束縛は無い。表に触れる関数は `test/db.ts` に置く)。口で作れない状態(利用者の登録・テストの間の後始末・同時の割り込み・読む口の無い値)だけ `test/db.ts` に関数を足して使う。除くのは制約のテスト(`test/schema.test.ts`)だけ。時刻を過去・先にするときは表を書き換えず `atTime`(`test/helpers.ts`)で口に記録させる(基盤 §8.3 の段 1)。
- `test/` の DO・D1 を使わないテスト(計算だけの関数のテスト)は名前を `*.unit.test.ts` にする(ミューテーションテストが Node で走らせる = `vitest.mutation.config.ts`)。計算だけの関数のファイルを足したら、ミューテーションテストの対象(`stryker.config.json` の `mutate`)に入っているかを確かめる。
- デシジョン表の行は、テストの題に行の番号をそのまま書く(`C13`・`K2`。数字だけの表は `A-1 の 2 行`)。`scripts/check-table-rows.mjs` が `npm test` の前に漏れを見つける。

## 開発
- 初回: `npm run dev:setup`(`scripts/dev-setup.mjs`。手元の運用のバケットに世帯ごとの今の DO の取り込みファイル = 移行を当てた空の表を置き(家族には開発の利用者 `dev@example.com`)、`.dev.vars` の `HOUSEHOLD_MAP` を書く)。手元の DO が既にあれば取り込みファイルは読まれない(表を作り直すときは `.wrangler/state/v3/do/` を消してから走らせ直す)。
- `npm run dev` → http://127.0.0.1:5173 (`DEV_PORT=5174` で変えられる。E2E も同じ変数を見る)。開発用のログイン(`dev/access-plugin.ts`)が `/api/*` に自前の鍵で署名した証明を付け、Worker は本番と同じ検証を通す。本番のビルドには入らない。
- 秘密(API キー・VAPID の秘密鍵)は `wrangler secret` と `.dev.vars` だけに置く(どちらも git に入れない)。
