-- 商品の負担(誰のお金から出すか)を商品カテゴリと別の列にする(2026-12-18 利用者「家族のついでに自分のもの買ったとき用。追加した分は次の振り込みに上乗せして」
-- 「商品カテゴリに紐付けていくと特有の機能を持った商品カテゴリが増えて例外が増えそう。そういう依存はやめよう」→ 問いの回答「移す」)。正本: docs/設計/データと照合.md 表 BD
-- 値の一覧は shared/burdens.ts の BURDEN_CODES と同じ。列を足すだけ(既定 = 家計費)なので items は作り直さない
-- (burden_user_id の外部キーは既定が NULL なので ADD COLUMN で足せる)。確かめは scripts/lib/migrate-checks.ts

ALTER TABLE items ADD COLUMN burden TEXT NOT NULL DEFAULT 'household' CHECK (burden IN ('household', 'extra', 'savings', 'personal'));
ALTER TABLE items ADD COLUMN burden_user_id INTEGER REFERENCES users(id) CHECK ((burden = 'personal') = (burden_user_id IS NOT NULL));

-- 前は商品カテゴリの種類で決めていた額の行き先を負担へ移す(前後で同じ行き先: 特別費 → 特別費、へそくりから → へそくりから)
-- 固定費入力にも負担(作る商品の負担。商品と同じ値と組の規則で、画面で選ぶ)。特別費・へそくりからの商品カテゴリの固定費入力は、商品カテゴリを変動費にした後も前と同じ行き先で作る
ALTER TABLE recurring_entries ADD COLUMN burden TEXT NOT NULL DEFAULT 'household' CHECK (burden IN ('household', 'extra', 'savings', 'personal'));
ALTER TABLE recurring_entries ADD COLUMN burden_user_id INTEGER REFERENCES users(id) CHECK ((burden = 'personal') = (burden_user_id IS NOT NULL));
UPDATE recurring_entries SET burden = 'extra' WHERE category_id IN (SELECT id FROM item_categories WHERE kind = 'extra');
UPDATE recurring_entries SET burden = 'savings' WHERE category_id IN (SELECT id FROM item_categories WHERE kind = 'savings');
UPDATE items SET burden = 'extra' WHERE category_id IN (SELECT id FROM item_categories WHERE kind = 'extra');
UPDATE items SET burden = 'savings' WHERE category_id IN (SELECT id FROM item_categories WHERE kind = 'savings');

-- へそくりからの商品カテゴリは何を買ったかを表さないので、やめる(前の商品はそのまま指す)
-- 続いている固定費入力が使う商品カテゴリはやめない(やめるとトリガー recurring_category_not_retired が移行ごと止める。2026-12-18 の本番の写しでは両方の世帯とも 0 件 = check:migrate が確かめる)
UPDATE item_categories SET retired_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
WHERE kind = 'savings' AND retired_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM recurring_entries r WHERE r.category_id = item_categories.id AND r.ended_at IS NULL);
-- 商品カテゴリの種類は変動費・固定費だけにする(旅行・家電などは何を買ったかの商品カテゴリとして残る)
UPDATE item_categories SET kind = 'variable' WHERE kind IN ('extra', 'savings');

-- 区分の code(表 M。shared/kinds.ts の KIND_CODES と同じ)に自費を足す(商品カテゴリの種類には選べない = 口が invalid_kind)
INSERT INTO item_category_kinds (code) VALUES ('personal');
-- 振込の記録に、上乗せの和(extras_total)のうち自費の分を足す(振込の内訳で特別費と自費の上乗せを別の行に出す = 表 TX。2026-12-18 利用者「自費の上乗せで分けたら」。前の記録は自費が無かったので 0)
ALTER TABLE contribution_payments ADD COLUMN personal_total INTEGER NOT NULL DEFAULT 0;
