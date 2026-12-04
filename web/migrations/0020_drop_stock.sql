-- 在庫の機能を消す(2026-12-03 利用者「在庫の機能はtodoに代替するから削除して」→ 記録も「入力適当だから消していいわ」)。
-- 消すのは: 在庫の品物(stock_items)・在庫の動き(stock_moves)・商品の在庫の列(items.stock_item_id・stock_quantity)と、
-- 残した JSON の中の在庫の 2 つ(AI の読み = receipts.ai_result の items[]、消した・直した支出の前の内容 = entry_history.snapshot の items[])。
-- items は葉の表(指す子が無い)なので、データと照合 §1.1 の「葉の表は CHECK を使い、変えるときは作り直す」で作り直す(列に外部キーがあり DROP COLUMN できない)。
-- 行の id と値は全部保つ。確かめは scripts/lib/migrate-checks.ts(本番の写しで npm run check:migrate)

-- 1. items を作り直す(在庫の 2 つの列と、その索引・CHECK を外す)
CREATE TABLE items_new (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL,
  entry_kind TEXT NOT NULL DEFAULT 'expense' CHECK (entry_kind = 'expense'),
  position INTEGER NOT NULL,
  name TEXT,
  category_id INTEGER NOT NULL REFERENCES item_categories(id),
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10)),
  base_amount INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  FOREIGN KEY (entry_id, entry_kind) REFERENCES entries(id, kind) ON DELETE CASCADE,
  UNIQUE (entry_id, position)
) STRICT;
INSERT INTO items_new (id, entry_id, entry_kind, position, name, category_id, tax_rate, base_amount, amount)
SELECT id, entry_id, entry_kind, position, name, category_id, tax_rate, base_amount, amount FROM items;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
CREATE INDEX items_category_id ON items(category_id);

-- 2. 在庫の表を消す(動きが品物を指すので、動きから)
DROP TABLE stock_moves;
DROP TABLE stock_items;

-- 3. 残した JSON から在庫の 2 つを外す(商品の並びの順は保つ)
-- 副問い合わせの結果は JSON の印(subtype)を持ち越さない(SQLite 3.45 以後)。外の json() で包み直さないと、配列が文字として入る
UPDATE receipts SET ai_result = json_set(ai_result, '$.items',
  json((SELECT json_group_array(json(json_remove(j.value, '$.stockItemId', '$.stockQuantity')) ORDER BY j.key) FROM json_each(receipts.ai_result, '$.items') AS j)))
-- ai_result の列には json_valid の CHECK が無いので、JSON でない値は触らない(CASE で json_type を JSON の時だけ評価する)
WHERE CASE WHEN json_valid(ai_result) THEN json_type(ai_result, '$.items') = 'array' ELSE 0 END;
UPDATE entry_history SET snapshot = json_set(snapshot, '$.items',
  json((SELECT json_group_array(json(json_remove(j.value, '$.stockItemId', '$.stockQuantity')) ORDER BY j.key) FROM json_each(entry_history.snapshot, '$.items') AS j)))
WHERE json_type(snapshot, '$.items') = 'array';
