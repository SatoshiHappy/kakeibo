# web/ の実装の規約

正本: `../docs/仕様/要求.md`・`../docs/設計/基盤.md`・`../docs/設計/データと照合.md`。画面の見本はモック 14 版(生成元 `../docs/work/2026111501_方針検討/outputs/モック_スマホ版_生成.py`)。

## 検査のコマンド(完了の前に全部走らせる)
- `npm test` = 表の行の検査 → Worker の結合テスト(`test/`)→ 画面の単体テスト(`src/**/*.test.ts`)
- `npm run typecheck`(`tsc -b`)・`npm run lint`(`oxlint`)
- `npm run e2e` = 開発サーバーを相手にする E2E(`e2e/`。WebKit の 390px・402px)→ 本番のビルドを相手にする E2E(`e2e-preview/`。Service Worker と表 K)。WebKit は WSL に OS のライブラリが要る(入れ済み。入れ直すなら `sudo env "PATH=$PATH" npx playwright install-deps webkit`)

## 作り変え(基盤 §8)の各段の終わりに走らせる検査
上の検査に加えて走らせる(時間がかかるので、変更のたびには走らせない)。
- `npm run speed` = 速さの基準(`e2e-speed/`。本番のビルドで 2 回目に開いたとき中身が 500 ms 未満で出るか。基盤 §8.4 の E5)
- `npm run mutation` = 計算だけの関数のミューテーションテスト(検出率 80% 未満で落ちる。基盤 §8.4 の E4)。対象のファイルは `stryker.config.json` の `mutate`。結果の画面は `reports/mutation/`(git に入れない)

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
| ミューテーションテスト | StrykerJS(`@stryker-mutator/core`・`vitest-runner`。`stryker.config.json`・`vitest.mutation.config.ts`。基盤 §8.3 の段 0)。TypeScript 7 には Stryker の tsconfig の書き換えが使う JS API が無いので、`tsconfigFile` は無いファイルを指して書き換えを飛ばす(tsconfig の参照はリポジトリの中だけなので要らない。この振る舞いに頼るので版を固定する) |
| Service Worker | 自前の `public/sw.js`(部品を足さない)。本番のビルドだけで登録する |
| 字体 | `@fontsource/noto-sans-jp`・`@fontsource/inter`(同梱。`src/main.tsx` で読む。外のオリジンから読まない) |

## API の呼び方
- 画面から API を呼ぶのは `src/lib/query.ts` の `api.request(key, params, body)`・`api.get(key, params)`(GET。`useQuery` の読み込みの関数や、cache に入れない 1 回の読み)・`useApiQuery(key, params)` だけ。`fetch` を直接書かない(401 の扱い = 基盤の表 K を 1 か所に保つ)。
- 鍵は契約(`shared/contracts/index.ts` の対応表)の「メソッド + パス」(例: `'PUT /api/expenses/:id'`)。パスの中の値と問い合わせの値は `params` で渡す。応答と体の型は契約から取る(`Res<K>`・`Body<K>`。呼ぶ所に自由な型を書かない)。計算の関数が受ける局所の型は、契約の値をそのまま渡せる狭い型にしてよい(渡す所で tsc が契約とのずれを落とす)。読み直しの条件・画像の URL などのパスも `pathOf(key, params)` で作り、`'/api/...'` を手で書かない。口を足す・形を変えるときは契約を先に直す(結合テストの `request` が成功の応答を全部契約に通す。基盤 §8.1)。
- 画面は契約を型だけ読む(`import type`。zod を画面の束に入れない。lint が落とす)。
- 1 つの画面は API 1 回で出す(基盤 §2.3)。足りなければ画面用の口を Worker に足す。
- 保存は押した時点で画面に出し(`useMutation` の `onMutate` で cache を直す)、失敗したら `onError` で戻して知らせる(基盤 §2.3)。
- 保存の後の読み直しは `refetchAfterSave`(`src/lib/query.ts`)で行う。`invalidateQueries` だけだと、最初の読み込みの途中に保存したとき保存の前の内容が出たままになる。
- 口が断る誤り(名前の重なり・配る先の無い外税など)をその場で直させる入力(品物の小窓・確かめて保存)の保存は、応答を待ってから閉じる・移る(誤りは入力の中に出す。データと照合 §4.7)。
- 入力の画面は `api.registerDraftSaver` で、401 の再読み込みの前に下書きを IndexedDB に残す関数を登録する(基盤 §3.2)。
- 応答の形を変えたら `src/lib/query.ts` の `CACHE_VERSION` を上げる(端末に残った古い形を捨てる)。
- IndexedDB に Blob を入れない(WebKit の使い捨ての環境で入らない)。写真などは `ArrayBuffer` にして置く(`src/lib/trayStore.ts`)。
- `public/sw.js` を変えたら、その中の `CACHE` の名前を上げる。`/api/*`・`/cdn-cgi/*` と、`_login` の付いた読み込み(表 K)は Service Worker に通させない(基盤 §2.3 の 1)。

## 画面の書き方
- 外のもの(字体・画像・スクリプト)を読み込みに足すときは、`public/_headers` の CSP も直す(本番のビルドの E2E が CSP 付きで走る。基盤 §3.2)。
- 対象のブラウザ: iPhone の Safari 26(ホーム画面に追加したアプリ)。Baseline でない機能は、modern-web-guidance の手引きの代わりの書き方に従う。
- 画面の HTML・CSS・ブラウザ側の JS を書く前に、modern-web-guidance のスキルで手引きを引く。
- 色・字・角丸は `src/styles.css` のトークン(`--bg`・`--fg`・`--c1` など)だけを使う。色を直書きしない。トークンは `light-dark()` で明暗の両方を持つ(明暗は表 Y = `src/lib/theme.ts`。index.html の明暗の script を変えたら `public/_headers` の CSP の sha256 も変える)。
- 入力欄の字は 16px、押す所は 44px 四方以上(`--target-size`)。アイコンだけの押す所には `aria-label`。
- 画面は `src/components/Shell.tsx` の `Screen`・`TopBar`(月を送る帯は `MonthBar`)で組む。下のタブはホーム・撮る・一覧・在庫・設定の 5 つ、たまに使うものは設定の画面(基盤 §2.2)。

## 費目の種類
- 種類で扱いが分かれる規則(ホームの合計・予算・グラフ・推移の臨時の列・固定費の 1 行・総計の並び)は、`shared/kinds.ts` の印(表 M)で分ける。`kind === 'variable'` のように種類の名前で分けない。SQL も `kindsWith(...)` を `json_each(?)` で渡す。
- `shared/` は画面と口の両方が読む。置くのは依存を持たない計算と、`shared/contracts/` の口の契約(zod の schema)だけ(基盤 §8.1)。

## Worker の SQL
- SQL(文と、batch の中で行を指す副問い合わせの式 `Ref`)を書くのは `worker/db/` だけ。口・突き合わせ・Cron は層の関数を呼ぶ(lint の `no-restricted-properties` が `worker/db/` の外の `.prepare`・`.exec` を落とす。`.batch` の禁止と `Ref` を層の外で作らせない検査は段 4。基盤 §8.1)。
- 置き場: 書く文(INSERT・UPDATE・DELETE)は書く表のファイル `worker/db/<表>.ts`。読む文は、文の中(副問い合わせを含む)に出る表が 1 つならその表のファイル、2 つ以上なら `worker/db/reads/<使う口・処理のファイル名>.ts`(2 つ以上の口が使う読みは、その 1 つのファイルに置き、ほかの口はそれを読む)。`Ref` を作る関数は `worker/db/ref.ts`、ファイルをまたいで埋めるほかの部品は `worker/db/parts.ts`。同じファイルに入る同じ文(空白の違いだけ)は 1 つの関数にする。
- 層の関数の形(段 4 で `{ sql, binds, schema }` に変えるまで): 1 つで流す文は層の中で実行して結果(行・変えた行の数)を返し、結果の行の型を持つ。batch に入れる文は `D1PreparedStatement` を返し(名前の終わりを `Stmt` にする)、batch は呼び手が流す。batch の結果の行の型は、段 4 で行の schema を入れるまで呼び手の読み替えのまま。
- 長さの変わる配列は `json_each(?)` で 1 つの値として渡す(`IN (?,?,…)` を組み立てない。D1 は 1 つの文に束ねる値が 100 まで = https://developers.cloudflare.com/d1/platform/limits/ )。

## テスト
- 業務の規則は API 側に置き、`test/` の結合テストで守る(`@cloudflare/vitest-plugin`)。
- 画面が応答から作る規則(表 G・表 H など)は、計算だけの関数にして `src/**/*.test.ts` で通す(DOM を使わない)。
- 結合テストの準備と確かめは口(`request`)で行い、表を直接触らない(lint の `no-restricted-properties` が `env.DB` を落とす)。口で作れない状態(利用者の登録・テストの間の後始末・同時の割り込み・読む口の無い値)だけ `test/db.ts` に関数を足して使う。除くのは制約のテスト(`test/schema.test.ts`)だけ。時刻を過去・先にするときは表を書き換えず `atTime`(`test/helpers.ts`)で口に記録させる(基盤 §8.3 の段 1)。
- `test/` の D1 を使わないテスト(計算だけの関数のテスト)は名前を `*.unit.test.ts` にする(ミューテーションテストが Node で走らせる = `vitest.mutation.config.ts`)。計算だけの関数のファイルを足したら、ミューテーションテストの対象(`stryker.config.json` の `mutate`)に入っているかを確かめる。
- デシジョン表の行は、テストの題に行の番号をそのまま書く(`C13`・`K2`。数字だけの表は `A-1 の 2 行`)。`scripts/check-table-rows.mjs` が `npm test` の前に漏れを見つける。

## 開発
- 初回: `npm run dev:setup`(ローカルの D1 に表を作り、開発の利用者 `dev@example.com` を入れる)。
- `npm run dev` → http://127.0.0.1:5173 (`DEV_PORT=5174` で変えられる。E2E も同じ変数を見る)。開発用のログイン(`dev/access-plugin.ts`)が `/api/*` に自前の鍵で署名した証明を付け、Worker は本番と同じ検証を通す。本番のビルドには入らない。
- 秘密(API キー・VAPID の秘密鍵)は `wrangler secret` と `.dev.vars` だけに置く(どちらも git に入れない)。
