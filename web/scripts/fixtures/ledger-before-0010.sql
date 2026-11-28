-- 移行 0010 より前の形の合成の写し(家族の記録を使わない)。`MIGRATE_BACKUP=scripts/fixtures/ledger-before-0010.sql npm run check:migrate` で、
-- 本番の写しに無い行(収入・資金移動・入金の明細データ・手数料の支出・紐づけ・拒否の組・在庫の数えの動き・消した id の隙間)を移行 0010・0011 に通す。
-- 作り方: ledger-before-0004.sql(0001〜0003 + 行)→ 0004〜0009 の移行をそのまま → d1_migrations に 4〜9 → 下の行(0009 の後の形で足す)
-- 行を書く移行の文の今の時刻(strftime の 'now')は固定の値に置き換えた(読み込むたびに同じ行になる = 2 回読んで比べるテストが秒の境目で食い違わない)。トリガーの定義の 'now' は表の形なのでそのまま
PRAGMA defer_foreign_keys = true;
-- 家計管理アプリの初期スキーマ。正本: docs/設計/データと照合.md §1
-- 子を持つ表は作り直さない(§1.1 の移行)。値が増えうる一覧は参照の表に置く。

-- §1.5 参照の表
CREATE TABLE payment_methods (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL,
  card_compatible INTEGER NOT NULL CHECK (card_compatible IN (0, 1)),
  statement_expected INTEGER NOT NULL CHECK (statement_expected IN (0, 1)),
  CHECK (statement_expected = 0 OR card_compatible = 1)
) STRICT;

CREATE TABLE expense_origins (code TEXT PRIMARY KEY) STRICT;
CREATE TABLE ai_read_states (code TEXT PRIMARY KEY) STRICT;
CREATE TABLE ai_error_kinds (code TEXT PRIMARY KEY) STRICT;

-- §1.2 利用者
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
  created_at TEXT NOT NULL
) STRICT;

-- §1.3 費目
CREATE TABLE category_kinds (
  code TEXT PRIMARY KEY
) STRICT;

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
  sort_order INTEGER NOT NULL,
  retired_at TEXT,
  kind TEXT NOT NULL REFERENCES category_kinds(code)
) STRICT;

CREATE TABLE system_categories (
  role TEXT PRIMARY KEY CHECK (role IN ('uncategorized')),
  category_id INTEGER NOT NULL UNIQUE REFERENCES categories(id)
) STRICT;

-- §1.4 予算
CREATE TABLE budgets (
  category_id INTEGER NOT NULL REFERENCES categories(id),
  from_month TEXT NOT NULL CHECK (date(from_month || '-01') IS from_month || '-01'),
  amount INTEGER CHECK (amount IS NULL OR amount >= 0),
  PRIMARY KEY (category_id, from_month)
) STRICT;

-- §1.7 レシート
CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL UNIQUE,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL,
  first_saved_at TEXT,
  ai_status TEXT NOT NULL REFERENCES ai_read_states(code),
  ai_attempt INTEGER NOT NULL CHECK (ai_attempt >= 1),
  ai_requested_at TEXT NOT NULL,
  ai_result TEXT CHECK ((ai_status = 'read') = (ai_result IS NOT NULL)),
  ai_error_kind TEXT REFERENCES ai_error_kinds(code)
    CHECK ((ai_status = 'failed') = (ai_error_kind IS NOT NULL)),
  ai_model TEXT
) STRICT;

CREATE TABLE receipt_images (
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  stored_at TEXT,
  UNIQUE (receipt_id, position)
) STRICT;

-- §1.8 明細の取り込み
CREATE TABLE statement_imports (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL UNIQUE,
  billing_month TEXT NOT NULL CHECK (date(billing_month || '-01') IS billing_month || '-01'),
  imported_by INTEGER NOT NULL REFERENCES users(id),
  imported_at TEXT NOT NULL,
  rows_in_file INTEGER NOT NULL,
  rows_new INTEGER NOT NULL,
  rows_changed INTEGER NOT NULL,
  rows_missing INTEGER NOT NULL
) STRICT;

-- §1.14 在庫を数える品物(品目が指すので、品目より前に作る)
CREATE TABLE stock_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
  notify_days INTEGER NOT NULL CHECK (notify_days BETWEEN 0 AND 365),
  retired_at TEXT,
  alerted_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;

-- §1.6 支出
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  origin TEXT NOT NULL REFERENCES expense_origins(code),
  client_request_id TEXT NOT NULL UNIQUE,
  receipt_id INTEGER UNIQUE REFERENCES receipts(id)
    CHECK (receipt_id IS NULL OR origin = 'person'),
  fee_charge_id INTEGER UNIQUE REFERENCES card_charges(id),
  spent_on TEXT NOT NULL CHECK (date(spent_on) IS spent_on),
  store_name TEXT NOT NULL,
  payment_method TEXT NOT NULL REFERENCES payment_methods(code),
  registered_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((origin = 'statement_fee') = (fee_charge_id IS NOT NULL)),
  UNIQUE (id, origin)
) STRICT;
CREATE INDEX expenses_spent_on ON expenses(spent_on);

CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10)),
  base_amount INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  stock_item_id INTEGER REFERENCES stock_items(id),
  stock_quantity INTEGER
    CHECK ((stock_item_id IS NULL) = (stock_quantity IS NULL))
    CHECK (stock_quantity IS NULL OR stock_quantity >= 1),
  UNIQUE (expense_id, position)
) STRICT;
CREATE INDEX items_category_id ON items(category_id);
CREATE INDEX items_stock_item_id ON items(stock_item_id) WHERE stock_item_id IS NOT NULL;

CREATE TABLE expense_adjustments (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('discount', 'tax')),
  amount INTEGER NOT NULL CHECK (amount <> 0),
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10))
) STRICT;
CREATE INDEX expense_adjustments_expense_id ON expense_adjustments(expense_id);

-- §1.9 カードの支払いの記録
CREATE TABLE card_charges (
  id INTEGER PRIMARY KEY,
  import_id INTEGER NOT NULL REFERENCES statement_imports(id),
  billing_month TEXT NOT NULL CHECK (date(billing_month || '-01') IS billing_month || '-01'),
  used_on TEXT NOT NULL CHECK (date(used_on) IS used_on),
  merchant TEXT NOT NULL,
  card_user TEXT NOT NULL,
  payment_type TEXT NOT NULL,
  amount_cell TEXT NOT NULL,
  amount INTEGER CHECK ((amount_cell = '-' AND amount IS NULL)
    OR (amount IS NOT NULL AND CAST(amount AS TEXT) = amount_cell)),
  fee INTEGER NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 1),
  expense_id INTEGER,
  expense_origin TEXT
    CHECK ((expense_id IS NULL) = (expense_origin IS NULL))
    CHECK (expense_origin IS NULL OR expense_origin <> 'statement_fee'),
  FOREIGN KEY (expense_id, expense_origin) REFERENCES expenses(id, origin) ON DELETE SET NULL,
  CHECK (amount IS NOT NULL OR expense_id IS NULL),
  UNIQUE (billing_month, used_on, merchant, card_user, amount_cell, ordinal)
) STRICT;
CREATE UNIQUE INDEX card_charges_one_row_per_statement_purchase
  ON card_charges(expense_id) WHERE expense_origin = 'statement_purchase';
CREATE INDEX card_charges_used_on ON card_charges(used_on);
CREATE INDEX card_charges_expense_id ON card_charges(expense_id);

-- §1.10〜1.12 人の判断の記録
CREATE TABLE match_rejections (
  card_charge_id INTEGER NOT NULL REFERENCES card_charges(id),
  expense_id INTEGER NOT NULL,
  expense_origin TEXT NOT NULL DEFAULT 'person' CHECK (expense_origin = 'person'),
  rejected_by INTEGER NOT NULL REFERENCES users(id),
  rejected_at TEXT NOT NULL,
  FOREIGN KEY (expense_id, expense_origin) REFERENCES expenses(id, origin) ON DELETE CASCADE,
  PRIMARY KEY (card_charge_id, expense_id)
) STRICT;
CREATE INDEX match_rejections_expense_id ON match_rejections(expense_id);

CREATE TABLE no_statement_acks (
  expense_id INTEGER PRIMARY KEY,
  expense_origin TEXT NOT NULL DEFAULT 'person' CHECK (expense_origin = 'person'),
  acked_by INTEGER NOT NULL REFERENCES users(id),
  acked_at TEXT NOT NULL,
  FOREIGN KEY (expense_id, expense_origin) REFERENCES expenses(id, origin) ON DELETE CASCADE
) STRICT;

CREATE TABLE diff_acks (
  expense_id INTEGER PRIMARY KEY,
  expense_origin TEXT NOT NULL DEFAULT 'person' CHECK (expense_origin = 'person'),
  accepted_diff INTEGER NOT NULL CHECK (accepted_diff <> 0),
  acked_by INTEGER NOT NULL REFERENCES users(id),
  acked_at TEXT NOT NULL,
  FOREIGN KEY (expense_id, expense_origin) REFERENCES expenses(id, origin) ON DELETE CASCADE
) STRICT;

-- §1.15 在庫の動きのうち人が押したもの(買って増えた分は items.stock_quantity が持つ)
CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('use', 'count')),
  delta INTEGER NOT NULL,
  counted INTEGER CHECK ((kind = 'use' AND delta = -1 AND counted IS NULL)
    OR (kind = 'count' AND counted IS NOT NULL AND counted >= 0)),
  moved_by INTEGER NOT NULL REFERENCES users(id),
  moved_at TEXT NOT NULL
) STRICT;
CREATE INDEX stock_moves_item_kind_moved_at ON stock_moves(stock_item_id, kind, moved_at);

-- §1.16 通知の宛先
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE CHECK (endpoint LIKE 'https://%'),
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- §1.13 規則が指す費目を守る
CREATE TRIGGER system_category_not_retired
BEFORE UPDATE OF retired_at ON categories
WHEN NEW.retired_at IS NOT NULL
 AND EXISTS (SELECT 1 FROM system_categories WHERE category_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'system category cannot be retired'); END;

CREATE TRIGGER system_categories_no_update
BEFORE UPDATE ON system_categories
BEGIN SELECT RAISE(ABORT, 'system_categories is fixed'); END;

CREATE TRIGGER system_categories_no_delete
BEFORE DELETE ON system_categories
BEGIN SELECT RAISE(ABORT, 'system_categories is fixed'); END;

-- 初期データ
INSERT INTO payment_methods (code, label, sort_order, card_compatible, statement_expected) VALUES
  ('rakuten_card', '楽天カード', 1, 1, 1),
  ('credit', 'クレジット(どのカードか不明)', 2, 1, 1),
  ('unknown', '不明', 3, 1, 0),
  ('other_card', '他のカード', 4, 0, 0),
  ('cash', '現金', 5, 0, 0),
  ('emoney', '電子マネー', 6, 0, 0),
  ('point', 'ポイント', 7, 0, 0),
  ('other', 'その他', 8, 0, 0);

INSERT INTO expense_origins (code) VALUES ('person'), ('statement_purchase'), ('statement_fee');
INSERT INTO ai_read_states (code) VALUES ('waiting'), ('read'), ('failed');
INSERT INTO ai_error_kinds (code) VALUES ('invalid_output'), ('quota'), ('timeout'), ('other');

INSERT INTO category_kinds (code) VALUES ('variable'), ('fixed'), ('extra');

INSERT INTO categories (id, name, sort_order, kind) VALUES
  (1, '食費', 1, 'variable'),
  (2, '外食', 2, 'variable'),
  (3, '日用品', 3, 'variable'),
  (4, '家賃', 4, 'fixed'),
  (5, '水道・光熱', 5, 'variable'),
  (6, '通信', 6, 'fixed'),
  (7, '交通', 7, 'variable'),
  (8, '医療', 8, 'variable'),
  (9, '衣服・美容', 9, 'variable'),
  (10, '趣味・娯楽', 10, 'variable'),
  (11, '教育', 11, 'variable'),
  (12, '交際', 12, 'variable'),
  (13, 'その他', 13, 'variable'),
  (14, '旅行', 14, 'extra'),
  (15, '引っ越し', 15, 'extra'),
  (16, '結婚', 16, 'extra'),
  (17, '家電', 17, 'extra'),
  (18, '臨時その他', 18, 'extra'),
  (19, '未分類', 19, 'variable');

INSERT INTO system_categories (role, category_id) VALUES ('uncategorized', 19);

-- 毎月決まった支出(docs/設計/データと照合.md §1.17・表 Q)。子を持つ表(expenses)には ADD COLUMN だけ(§1.1)

CREATE TABLE recurring_expenses (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL REFERENCES payment_methods(code),
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  next_on TEXT NOT NULL CHECK (date(next_on) IS next_on),
  ended_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

ALTER TABLE expenses ADD COLUMN recurring_id INTEGER REFERENCES recurring_expenses(id);
CREATE INDEX expenses_recurring_id ON expenses(recurring_id) WHERE recurring_id IS NOT NULL;

-- 止めていない登録が指す費目はやめられない(§1.13 と同じ守り)。未分類(system_categories)は system_category_not_retired が断る
-- (SQLite は後に作ったトリガーを先に動かすので、ここで外して結果を 1 つにする = 優先は system_category)
CREATE TRIGGER recurring_category_not_retired
BEFORE UPDATE OF retired_at ON categories
WHEN NEW.retired_at IS NOT NULL
 AND EXISTS (SELECT 1 FROM recurring_expenses WHERE category_id = NEW.id AND ended_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM system_categories WHERE category_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'category used by recurring expense'); END;

-- 逆向き: やめた費目で登録する・直すことも止める(口の読んでから書くの間に費目がやめられても、止めていない登録がやめた費目を指さない)
CREATE TRIGGER recurring_category_active_on_insert
BEFORE INSERT ON recurring_expenses
WHEN (SELECT retired_at FROM categories WHERE id = NEW.category_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'recurring expense category retired'); END;

CREATE TRIGGER recurring_category_active_on_update
BEFORE UPDATE OF category_id, ended_at ON recurring_expenses
WHEN NEW.ended_at IS NULL AND (SELECT retired_at FROM categories WHERE id = NEW.category_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'recurring expense category retired'); END;

-- 家賃などの引き落とし(現金の次に並べる)
UPDATE payment_methods SET sort_order = sort_order + 1 WHERE sort_order >= 6;
INSERT INTO payment_methods (code, label, sort_order, card_compatible, statement_expected) VALUES ('bank_transfer', '口座振替', 6, 0, 0);

-- 費目の種類「貯蓄から」(docs/設計/データと照合.md 表 M の M4・表 Z)。参照の表に値を足すだけ(§1.3)
INSERT INTO category_kinds (code) VALUES ('savings');

-- 初めから入れる費目「貯蓄から」。同じ名前の費目が既にあれば足さない(名前は UNIQUE)
INSERT INTO categories (name, sort_order, kind)
SELECT '貯蓄から', COALESCE(MAX(sort_order), 0) + 1, 'savings' FROM categories
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE name = '貯蓄から');

CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);
INSERT INTO d1_migrations (id, name, applied_at) VALUES (1, '0001_init.sql', '2026-11-16 00:00:00'), (2, '0002_recurring.sql', '2026-11-16 00:00:00'), (3, '0003_savings_kind.sql', '2026-11-21 00:00:00');

INSERT INTO users (id, email, display_name, created_at) VALUES (1, 'a@example.com', 'アリス', '2026-11-01T00:00:00Z'), (2, 'b@example.com', 'ボブ', '2026-11-01T00:00:00Z');
INSERT INTO recurring_expenses (id, client_request_id, name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at)
VALUES (1, 'rec-1', '家賃', 4, 100000, 'bank_transfer', 27, '2026-12-27', NULL, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
       (2, 'rec-2', '昔の会費', 13, 500, 'cash', 1, '2026-12-01', '2026-11-10T00:00:00Z', 2, '2026-11-01T00:00:00Z', '2026-11-10T00:00:00Z');
INSERT INTO receipts (id, client_request_id, uploaded_by, uploaded_at, first_saved_at, ai_status, ai_attempt, ai_requested_at, ai_result, ai_error_kind, ai_model)
VALUES (1, 'rcpt-1', 1, '2026-10-12T00:00:00Z', '2026-10-12T00:00:00Z', 'failed', 1, '2026-10-12T00:00:00Z', NULL, 'other', NULL);
INSERT INTO stock_items (id, name, notify_days, retired_at, alerted_at, created_by, created_at) VALUES (1, '洗剤', 14, NULL, NULL, 1, '2026-10-01T00:00:00Z');
INSERT INTO statement_imports (id, client_request_id, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
VALUES (1, 'import-1', '2026-11', 2, '2026-11-05T00:00:00Z', 5, 5, 0, 0);
-- 支出: 1 人(レシート・明細データ 2 つに紐づく)、2 人(繰り返し入力)、3 未登録、4 手数料、5 人(拒否・明細に無い・差あり)
INSERT INTO expenses (id, origin, client_request_id, receipt_id, fee_charge_id, spent_on, store_name, payment_method, registered_by, created_at, updated_at, recurring_id) VALUES
 (1, 'person', 'p-1', 1, NULL, '2026-10-12', 'スーパー "北"', 'rakuten_card', 1, '2026-10-12T00:00:00Z', '2026-10-13T00:00:00Z', NULL),
 (2, 'person', 'recurring-1-2026-10-27', NULL, NULL, '2026-10-27', '家賃', 'bank_transfer', 1, '2026-10-27T00:00:00Z', '2026-10-27T00:00:00Z', 1),
 (3, 'statement_purchase', 'stmt-purchase-1', NULL, NULL, '2026-10-20', 'ＡＢＣ\ストア/本店', 'rakuten_card', 2, '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z', NULL),
 (4, 'statement_fee', 'stmt-fee-1', NULL, 4, '2026-11-01', '家電の分割', 'rakuten_card', 2, '2026-11-05T00:00:00Z', '2026-11-05T00:00:00Z', NULL),
 (5, 'person', 'p-5', NULL, NULL, '2026-10-15', '薬局', 'rakuten_card', 2, '2026-10-15T00:00:00Z', '2026-10-15T00:00:00Z', NULL);
INSERT INTO items (id, expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity) VALUES
 (1, 1, 1, '牛乳', 1, 8, 200, 216, NULL, NULL), (2, 1, 2, '洗剤', 3, 10, 300, 330, 1, 2),
 (3, 2, 1, '家賃', 4, NULL, 100000, 100000, NULL, NULL),
 (4, 3, 1, NULL, 19, NULL, 1500, 1500, NULL, NULL),
 (5, 4, 1, NULL, 17, NULL, 300, 300, NULL, NULL),
 (6, 5, 1, '薬', 8, NULL, 980, 980, NULL, NULL);
INSERT INTO expense_adjustments (id, expense_id, kind, amount, tax_rate) VALUES (1, 1, 'tax', 46, NULL);
INSERT INTO card_charges (id, import_id, billing_month, used_on, merchant, card_user, payment_type, amount_cell, amount, fee, ordinal, expense_id, expense_origin) VALUES
 (1, 1, '2026-11', '2026-10-12', 'スーパー "北"', '本人', '1回払い', '300', 300, 0, 1, 1, 'person'),
 (2, 1, '2026-11', '2026-10-12', 'スーパー "北"', '本人', '1回払い', '246', 246, 0, 1, 1, 'person'),
 (3, 1, '2026-11', '2026-10-20', 'ＡＢＣ\ストア/本店', '家族', '1回払い', '1500', 1500, 0, 1, 3, 'statement_purchase'),
 (4, 1, '2026-11', '2026-08-01', '家電の分割', '本人', '分割', '-', NULL, 300, 1, NULL, NULL),
 (5, 1, '2026-11', '2026-10-15', '薬局', '本人', '1回払い', '-980', -980, 0, 1, NULL, NULL);
INSERT INTO match_rejections (card_charge_id, expense_id, expense_origin, rejected_by, rejected_at) VALUES (5, 5, 'person', 1, '2026-11-06T00:00:00Z');
INSERT INTO no_statement_acks (expense_id, expense_origin, acked_by, acked_at) VALUES (5, 'person', 2, '2026-11-06T00:00:00Z');
INSERT INTO diff_acks (expense_id, expense_origin, accepted_diff, acked_by, acked_at) VALUES (1, 'person', -300, 1, '2026-11-06T00:00:00Z');
INSERT INTO stock_moves (id, stock_item_id, kind, delta, counted, moved_by, moved_at) VALUES (1, 1, 'use', -1, NULL, 1, '2026-10-20T00:00:00Z'), (2, 1, 'count', 0, 1, 2, '2026-10-25T00:00:00Z');

-- ==== migrations/0004_ledger_create.sql
-- 段 6: 台帳の表を作って写す(作り直しの 1 つ目。古い表を落とすのは 0005)。
-- 正本: docs/設計/データと照合.md §1(段 6 で書き換えた節)・§1.1 の「子を持つ表を作り直すとき」・表 AS。本番での当て方は基盤 §8.3 の段 6
-- 行の id は全部保つ(画面・口・端末の下書きが id で指すため)。写す順は外部キーの向きによらない(下の PRAGMA で確かめを COMMIT まで延ばす)
PRAGMA defer_foreign_keys = true;

-- 名前だけを変える表(子の外部キーとトリガーの本文は新しい名前に書き換わる。手元の D1 で確かめた = 相談_台帳の表の形_Fable.md の事実)
ALTER TABLE categories RENAME TO item_categories;
ALTER TABLE category_kinds RENAME TO item_category_kinds;
ALTER TABLE expense_origins RENAME TO entry_origins;

-- 名前を保って作り直す表は、古い方を _old へ移す(子の外部キーは _old を指すようになる)。索引は _old に付いていくので、同じ名前で作る分を落とす
ALTER TABLE statement_imports RENAME TO statement_imports_old;
ALTER TABLE items RENAME TO items_old;
ALTER TABLE match_rejections RENAME TO match_rejections_old;
ALTER TABLE no_statement_acks RENAME TO no_statement_acks_old;
ALTER TABLE diff_acks RENAME TO diff_acks_old;
DROP INDEX items_category_id;
DROP INDEX items_stock_item_id;

-- 古い繰り返し入力の表を指すトリガー(作り直した表に作り直す)
DROP TRIGGER recurring_category_not_retired;
DROP TRIGGER recurring_category_active_on_insert;
DROP TRIGGER recurring_category_active_on_update;

-- §1.5・§1.9・§1.18 参照の表
CREATE TABLE entry_kinds (code TEXT PRIMARY KEY) STRICT;
INSERT INTO entry_kinds (code) VALUES ('expense'), ('income'), ('transfer');
CREATE TABLE asset_kinds (code TEXT PRIMARY KEY) STRICT;
INSERT INTO asset_kinds (code) VALUES ('wallet'), ('savings'), ('investment'), ('card');
CREATE TABLE statement_sources (code TEXT PRIMARY KEY) STRICT;
INSERT INTO statement_sources (code) VALUES ('rakuten_card');

-- §1.18 資産(行はまだ無い)
CREATE TABLE assets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  kind TEXT NOT NULL REFERENCES asset_kinds(code),
  sort_order INTEGER NOT NULL,
  retired_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX assets_name ON assets(name);

-- §1.8 明細の取り込み
CREATE TABLE statement_imports (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL,
  source TEXT NOT NULL REFERENCES statement_sources(code),
  billing_month TEXT CHECK (billing_month IS NULL OR date(billing_month || '-01') IS billing_month || '-01'),
  -- NULL = 人でない取り込み(自動の取り込みを足すとき。人が取り込むときは口が入れる)
  imported_by INTEGER REFERENCES users(id),
  imported_at TEXT NOT NULL,
  rows_in_file INTEGER NOT NULL,
  rows_new INTEGER NOT NULL,
  rows_changed INTEGER NOT NULL,
  rows_missing INTEGER NOT NULL,
  UNIQUE (id, source)
) STRICT;
CREATE UNIQUE INDEX statement_imports_client_request_id ON statement_imports(client_request_id);

-- §1.17 繰り返し入力
CREATE TABLE recurring_entries (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL,
  kind TEXT NOT NULL REFERENCES entry_kinds(code),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category_id INTEGER REFERENCES item_categories(id) CHECK (kind <> 'expense' OR category_id IS NOT NULL),
  -- 収入の額の符号は収入の画面で決める(entries と同じく縛らない)
  amount INTEGER NOT NULL CHECK (kind = 'income' OR amount > 0),
  payment_method TEXT REFERENCES payment_methods(code) CHECK (kind <> 'expense' OR payment_method IS NOT NULL),
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  next_on TEXT NOT NULL CHECK (date(next_on) IS next_on),
  ended_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX recurring_entries_client_request_id ON recurring_entries(client_request_id);

-- §1.6 入出金(資産の CHECK は表 AS)
CREATE TABLE entries (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL REFERENCES entry_kinds(code),
  origin TEXT NOT NULL REFERENCES entry_origins(code),
  client_request_id TEXT NOT NULL,
  occurred_on TEXT NOT NULL CHECK (date(occurred_on) IS occurred_on),
  from_asset_id INTEGER REFERENCES assets(id),
  to_asset_id INTEGER REFERENCES assets(id),
  amount INTEGER CHECK ((kind = 'expense') = (amount IS NULL)) CHECK (kind <> 'transfer' OR amount > 0),
  store_name TEXT CHECK (kind <> 'expense' OR store_name IS NOT NULL),
  payment_method TEXT REFERENCES payment_methods(code) CHECK (kind <> 'expense' OR payment_method IS NOT NULL),
  receipt_id INTEGER REFERENCES receipts(id) CHECK (receipt_id IS NULL OR origin = 'person'),
  fee_row_id INTEGER REFERENCES statement_rows(id),
  recurring_id INTEGER REFERENCES recurring_entries(id),
  registered_by INTEGER REFERENCES users(id) CHECK ((origin = 'person') = (registered_by IS NOT NULL)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((origin = 'statement_fee') = (fee_row_id IS NOT NULL)),
  CHECK (kind <> 'expense' OR to_asset_id IS NULL),
  CHECK (kind <> 'income' OR from_asset_id IS NULL),
  CHECK (kind <> 'transfer' OR from_asset_id IS NOT NULL OR to_asset_id IS NOT NULL),
  CHECK (from_asset_id IS NULL OR from_asset_id IS NOT to_asset_id),
  UNIQUE (id, origin),
  UNIQUE (id, kind)
) STRICT;
CREATE UNIQUE INDEX entries_client_request_id ON entries(client_request_id);
CREATE UNIQUE INDEX entries_receipt_id ON entries(receipt_id);
CREATE UNIQUE INDEX entries_fee_row_id ON entries(fee_row_id);
CREATE INDEX entries_occurred_on ON entries(occurred_on);
CREATE INDEX entries_recurring_id ON entries(recurring_id) WHERE recurring_id IS NOT NULL;

-- §1.9 明細データ
CREATE TABLE statement_rows (
  id INTEGER PRIMARY KEY,
  import_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  row_key TEXT NOT NULL,
  occurred_on TEXT NOT NULL CHECK (date(occurred_on) IS occurred_on),
  description TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  amount INTEGER,
  fee INTEGER NOT NULL,
  billing_month TEXT CHECK (billing_month IS NULL OR date(billing_month || '-01') IS billing_month || '-01'),
  card_user TEXT,
  payment_type TEXT,
  -- 楽天: 列「{M}月支払金額」「当月請求額」の書いてあるままの文字(引き落としの資金移動を作るときの材料。段 6 の前の明細データは持っていないので NULL)
  month_payment_cell TEXT,
  billed_cell TEXT,
  entry_id INTEGER,
  entry_origin TEXT
    CHECK ((entry_id IS NULL) = (entry_origin IS NULL))
    CHECK (entry_origin IS NULL OR entry_origin <> 'statement_fee'),
  FOREIGN KEY (import_id, source) REFERENCES statement_imports(id, source),
  FOREIGN KEY (entry_id, entry_origin) REFERENCES entries(id, origin) ON DELETE SET NULL,
  CHECK (amount IS NOT NULL OR entry_id IS NULL)
) STRICT;
CREATE UNIQUE INDEX statement_rows_key ON statement_rows(source, row_key);
CREATE UNIQUE INDEX statement_rows_one_row_per_statement_purchase ON statement_rows(entry_id) WHERE entry_origin = 'statement_purchase';
CREATE INDEX statement_rows_occurred_on ON statement_rows(occurred_on);
CREATE INDEX statement_rows_entry_id ON statement_rows(entry_id);
CREATE INDEX statement_rows_billing_month ON statement_rows(billing_month);

-- §1.6 商品・値引きと外税(支出だけが持つ)
CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL,
  entry_kind TEXT NOT NULL DEFAULT 'expense' CHECK (entry_kind = 'expense'),
  position INTEGER NOT NULL,
  name TEXT,
  category_id INTEGER NOT NULL REFERENCES item_categories(id),
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10)),
  base_amount INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  stock_item_id INTEGER REFERENCES stock_items(id),
  stock_quantity INTEGER
    CHECK ((stock_item_id IS NULL) = (stock_quantity IS NULL))
    CHECK (stock_quantity IS NULL OR stock_quantity >= 1),
  FOREIGN KEY (entry_id, entry_kind) REFERENCES entries(id, kind) ON DELETE CASCADE,
  UNIQUE (entry_id, position)
) STRICT;
CREATE INDEX items_category_id ON items(category_id);
CREATE INDEX items_stock_item_id ON items(stock_item_id) WHERE stock_item_id IS NOT NULL;

CREATE TABLE entry_adjustments (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL,
  entry_kind TEXT NOT NULL DEFAULT 'expense' CHECK (entry_kind = 'expense'),
  kind TEXT NOT NULL CHECK (kind IN ('discount', 'tax')),
  amount INTEGER NOT NULL CHECK (amount <> 0),
  tax_rate INTEGER CHECK (tax_rate IS NULL OR tax_rate IN (0, 8, 10)),
  FOREIGN KEY (entry_id, entry_kind) REFERENCES entries(id, kind) ON DELETE CASCADE
) STRICT;
CREATE INDEX entry_adjustments_entry_id ON entry_adjustments(entry_id);

-- §1.10〜1.12 人の判断の記録
CREATE TABLE match_rejections (
  statement_row_id INTEGER NOT NULL REFERENCES statement_rows(id),
  entry_id INTEGER NOT NULL,
  entry_origin TEXT NOT NULL DEFAULT 'person' CHECK (entry_origin = 'person'),
  rejected_by INTEGER NOT NULL REFERENCES users(id),
  rejected_at TEXT NOT NULL,
  FOREIGN KEY (entry_id, entry_origin) REFERENCES entries(id, origin) ON DELETE CASCADE,
  PRIMARY KEY (statement_row_id, entry_id)
) STRICT;
CREATE INDEX match_rejections_entry_id ON match_rejections(entry_id);

CREATE TABLE no_statement_acks (
  entry_id INTEGER PRIMARY KEY,
  entry_origin TEXT NOT NULL DEFAULT 'person' CHECK (entry_origin = 'person'),
  acked_by INTEGER NOT NULL REFERENCES users(id),
  acked_at TEXT NOT NULL,
  FOREIGN KEY (entry_id, entry_origin) REFERENCES entries(id, origin) ON DELETE CASCADE
) STRICT;

CREATE TABLE diff_acks (
  entry_id INTEGER PRIMARY KEY,
  entry_origin TEXT NOT NULL DEFAULT 'person' CHECK (entry_origin = 'person'),
  accepted_diff INTEGER NOT NULL CHECK (accepted_diff <> 0),
  acked_by INTEGER NOT NULL REFERENCES users(id),
  acked_at TEXT NOT NULL,
  FOREIGN KEY (entry_id, entry_origin) REFERENCES entries(id, origin) ON DELETE CASCADE
) STRICT;

-- 写す(値は変えない。変えるのは次の 3 つ: 種類 = 支出・資産 = 空(表 AS の 1 行)・未登録の支出と手数料の支出の登録者 = NULL(用語集「未登録 = 登録者がいない」))
INSERT INTO statement_imports (id, client_request_id, source, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
SELECT id, client_request_id, 'rakuten_card', billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing FROM statement_imports_old;

INSERT INTO recurring_entries (id, client_request_id, kind, name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at)
SELECT id, client_request_id, 'expense', name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at FROM recurring_expenses;

INSERT INTO entries (id, kind, origin, client_request_id, occurred_on, from_asset_id, to_asset_id, amount, store_name, payment_method, receipt_id, fee_row_id, recurring_id, registered_by, created_at, updated_at)
SELECT id, 'expense', origin, client_request_id, spent_on, NULL, NULL, NULL, store_name, payment_method, receipt_id, fee_charge_id, recurring_id,
       CASE WHEN origin = 'person' THEN registered_by END, created_at, updated_at
FROM expenses;

-- 行の鍵は楽天カードの変換(worker/domain/statement-csv.ts の rowKeyOf)と同じ 6 つの値の JSON の配列
INSERT INTO statement_rows (id, import_id, source, row_key, occurred_on, description, direction, amount, fee, billing_month, card_user, payment_type, entry_id, entry_origin)
SELECT id, import_id, 'rakuten_card', json_array(billing_month, used_on, merchant, card_user, amount_cell, ordinal), used_on, merchant, 'out', amount, fee,
       billing_month, card_user, payment_type, expense_id, expense_origin
FROM card_charges;

INSERT INTO items (id, entry_id, entry_kind, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity)
SELECT id, expense_id, 'expense', position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items_old;

INSERT INTO entry_adjustments (id, entry_id, entry_kind, kind, amount, tax_rate)
SELECT id, expense_id, 'expense', kind, amount, tax_rate FROM expense_adjustments;

INSERT INTO match_rejections (statement_row_id, entry_id, entry_origin, rejected_by, rejected_at)
SELECT card_charge_id, expense_id, expense_origin, rejected_by, rejected_at FROM match_rejections_old;

INSERT INTO no_statement_acks (entry_id, entry_origin, acked_by, acked_at)
SELECT expense_id, expense_origin, acked_by, acked_at FROM no_statement_acks_old;

INSERT INTO diff_acks (entry_id, entry_origin, accepted_diff, acked_by, acked_at)
SELECT expense_id, expense_origin, accepted_diff, acked_by, acked_at FROM diff_acks_old;

-- §1.13・§1.17 繰り返し入力が指す商品カテゴリを守るトリガー(写した後に作る。止めた登録は前からやめた商品カテゴリを指していてよい)
CREATE TRIGGER recurring_category_not_retired
BEFORE UPDATE OF retired_at ON item_categories
WHEN NEW.retired_at IS NOT NULL
 AND EXISTS (SELECT 1 FROM recurring_entries WHERE category_id = NEW.id AND ended_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM system_categories WHERE category_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'category used by recurring expense'); END;

CREATE TRIGGER recurring_category_active_on_insert
BEFORE INSERT ON recurring_entries
WHEN (SELECT retired_at FROM item_categories WHERE id = NEW.category_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'recurring expense category retired'); END;

CREATE TRIGGER recurring_category_active_on_update
BEFORE UPDATE OF category_id, ended_at ON recurring_entries
WHEN NEW.ended_at IS NULL AND (SELECT retired_at FROM item_categories WHERE id = NEW.category_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'recurring expense category retired'); END;

-- ==== migrations/0005_ledger_drop_old.sql
-- 段 6: 古い台帳の表を落とす(作り直しの 2 つ目。0004 で写した後)。正本: docs/設計/データと照合.md §1.1 の「子を持つ表を作り直すとき」
-- 子から落とす(子を落としても親の行は動かない)。expenses と card_charges は互いを指す輪なので、外部キーの確かめを COMMIT まで延ばして両方を落とす
PRAGMA defer_foreign_keys = true;

DROP TABLE match_rejections_old;
DROP TABLE no_statement_acks_old;
DROP TABLE diff_acks_old;
DROP TABLE items_old;
DROP TABLE expense_adjustments;
DROP TABLE card_charges;
DROP TABLE expenses;
DROP TABLE recurring_expenses;
DROP TABLE statement_imports_old;

-- ==== migrations/0006_paid_from.sql
-- 支払元・立て替え・振込の記録(2026-11-25)。正本: docs/設計/データと照合.md §1.2・§1.5・§1.17・§1.18・§1.19・表 PF・表 TR・表 TD
-- 足すだけの移行(表・列・索引・値・トリガーを足す。既存の支出・繰り返し入力の行は書き換えない)

-- §1.2 負担額(NULL = 振込の対象でない)
ALTER TABLE users ADD COLUMN contribution INTEGER CHECK (contribution IS NULL OR contribution >= 0);

-- §1.18 名義と人の財布(1 人に 1 つ)
ALTER TABLE assets ADD COLUMN owner_id INTEGER REFERENCES users(id);
CREATE UNIQUE INDEX assets_wallet_owner ON assets(owner_id) WHERE kind = 'wallet' AND owner_id IS NOT NULL;

INSERT INTO assets (name, kind, sort_order, created_at, owner_id)
SELECT display_name || 'の財布', 'wallet', id, '2026-11-20T00:00:00Z', id FROM users;

CREATE TRIGGER users_wallet
AFTER INSERT ON users
BEGIN
  INSERT INTO assets (name, kind, sort_order, created_at, owner_id)
  VALUES (NEW.display_name || 'の財布', 'wallet', NEW.id, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), NEW.id);
END;

-- §1.5 支払元の選択肢(選べるのは楽天カード・財布・その他の家計。ほかの値は過去の行が持つまま残す)
ALTER TABLE payment_methods ADD COLUMN selectable INTEGER NOT NULL DEFAULT 0 CHECK (selectable IN (0, 1));
UPDATE payment_methods SET sort_order = sort_order + 10 WHERE code <> 'rakuten_card';
INSERT INTO payment_methods (code, label, sort_order, card_compatible, statement_expected, selectable) VALUES
  ('wallet', '財布', 2, 0, 0, 1),
  ('household_other', 'その他の家計', 3, 0, 0, 1);
UPDATE payment_methods SET selectable = 1 WHERE code = 'rakuten_card';

-- §1.17 繰り返し入力の出る資産(作る支出に写す)
ALTER TABLE recurring_entries ADD COLUMN from_asset_id INTEGER REFERENCES assets(id);

-- §1.19 振込の記録
CREATE TABLE contribution_payments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  month TEXT NOT NULL CHECK (date(month || '-01') IS month || '-01'),
  due INTEGER NOT NULL CHECK (due >= 0),
  paid INTEGER NOT NULL CHECK (paid >= 0),
  -- 記録したときのその人の立て替えの和(表 TR の内訳: 前の振込の後に増えた・減った立て替え)
  advances_total INTEGER NOT NULL,
  registered_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, month)
) STRICT;

-- 表 PF の「起きない」: 支出・繰り返し入力の決済方法が財布であることと、出る資産が人の財布であることは両方向で一致する
-- (口が先に 400 で断る。移行の後に前の版の Worker が動く間・前の版へ戻したときと、口の漏れの守り。NULL を比べるので IS で書く)
CREATE TRIGGER entries_wallet_asset_on_insert
BEFORE INSERT ON entries
WHEN NEW.kind = 'expense'
 AND (NEW.payment_method IS 'wallet') IS NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.from_asset_id AND kind = 'wallet' AND owner_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'wallet payment and wallet asset must match'); END;

CREATE TRIGGER entries_wallet_asset_on_update
BEFORE UPDATE OF payment_method, from_asset_id ON entries
WHEN NEW.kind = 'expense'
 AND (NEW.payment_method IS 'wallet') IS NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.from_asset_id AND kind = 'wallet' AND owner_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'wallet payment and wallet asset must match'); END;

CREATE TRIGGER recurring_wallet_asset_on_insert
BEFORE INSERT ON recurring_entries
WHEN NEW.kind = 'expense'
 AND (NEW.payment_method IS 'wallet') IS NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.from_asset_id AND kind = 'wallet' AND owner_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'wallet payment and wallet asset must match'); END;

CREATE TRIGGER recurring_wallet_asset_on_update
BEFORE UPDATE OF payment_method, from_asset_id ON recurring_entries
WHEN NEW.kind = 'expense'
 AND (NEW.payment_method IS 'wallet') IS NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.from_asset_id AND kind = 'wallet' AND owner_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'wallet payment and wallet asset must match'); END;

-- 表 PF の PF7: 立て替え(決済方法が財布)の支出は明細データを持たない。口が先に 409 で断るが、読んでから書くまでの間の
-- 支払元の直しと紐づけ(人の手・自動の突き合わせ)の割り込みはここで止める(誤りの文は層の isWalletWithStatement が見分ける)
CREATE TRIGGER statement_rows_not_to_wallet_on_insert
BEFORE INSERT ON statement_rows
WHEN NEW.entry_id IS NOT NULL AND (SELECT payment_method FROM entries WHERE id = NEW.entry_id) IS 'wallet'
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;

CREATE TRIGGER statement_rows_not_to_wallet_on_update
BEFORE UPDATE OF entry_id ON statement_rows
WHEN NEW.entry_id IS NOT NULL AND (SELECT payment_method FROM entries WHERE id = NEW.entry_id) IS 'wallet'
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;

CREATE TRIGGER entries_wallet_without_statement
BEFORE UPDATE OF payment_method ON entries
WHEN NEW.payment_method IS 'wallet' AND EXISTS (SELECT 1 FROM statement_rows WHERE entry_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;

-- ==== migrations/0007_contribution_amounts.sql
-- 負担額の履歴(データと照合 §1.20。2026-11-26 ユーザー指摘「期間指定して履歴で持つ方がいい」)。足すだけ
CREATE TABLE contribution_amounts (
  user_id INTEGER NOT NULL REFERENCES users(id),
  from_month TEXT NOT NULL CHECK (date(from_month || '-01') IS from_month || '-01'),
  amount INTEGER CHECK (amount IS NULL OR amount >= 0),
  PRIMARY KEY (user_id, from_month)
) STRICT;

-- 今の負担額(1 つの値)を、その人の最初の振込の記録の月(無ければ移行した月 = 日本時間)から効く行として写す
INSERT INTO contribution_amounts (user_id, from_month, amount)
SELECT u.id,
       COALESCE((SELECT MIN(p.month) FROM contribution_payments p WHERE p.user_id = u.id), '2026-11'),
       u.contribution
FROM users u WHERE u.contribution IS NOT NULL;

-- ==== migrations/0008_drop_users_contribution.sql
-- 負担額の 1 つの値の列を消す(履歴 contribution_amounts へ 0007 で写した。データと照合 §1.2。2026-11-26 ユーザー回答「消す」)。
-- 0007 の版の Worker(d1e38c5a)を出し、両方の D1 で users.contribution と履歴の最新の行が合うのを確かめた後に当てた(2026-11-26)
ALTER TABLE users DROP COLUMN contribution;

-- ==== migrations/0009_paid_from_household.sql
-- 選べない決済方法(クレジット・電子マネー・現金・口座振替など)の支出と繰り返し入力を、家計の支払元へ寄せる
-- (2026-11-26 ユーザー指示「既存の明細は基本家計から出したことにして良い」。人の財布から出たものはユーザーが先に財布へ直した)。
-- カードと合う決済方法(明細と突き合わせる)は楽天カード、ほかはその他の家計(自動で紐づけるかは変えない。不明だった支出は「明細に無い」の対象になる)。
-- 版(updated_at)を進める(開いたままの古い画面・下書きが前の決済方法で上書きしないよう、直す保存を 409 changed にする)
UPDATE entries
SET payment_method = CASE WHEN (SELECT card_compatible FROM payment_methods WHERE code = entries.payment_method) = 1 THEN 'rakuten_card' ELSE 'household_other' END,
    updated_at = '2026-11-20T00:00:00Z'
WHERE kind = 'expense' AND payment_method IN (SELECT code FROM payment_methods WHERE selectable = 0);

UPDATE recurring_entries
SET payment_method = CASE WHEN (SELECT card_compatible FROM payment_methods WHERE code = recurring_entries.payment_method) = 1 THEN 'rakuten_card' ELSE 'household_other' END,
    updated_at = '2026-11-20T00:00:00Z'
WHERE payment_method IN (SELECT code FROM payment_methods WHERE selectable = 0);

INSERT INTO d1_migrations (id, name, applied_at) VALUES (4, '0004_ledger_create.sql', '2026-11-23 00:00:00'), (5, '0005_ledger_drop_old.sql', '2026-11-23 00:00:00'), (6, '0006_paid_from.sql', '2026-11-24 00:00:00'),
 (7, '0007_contribution_amounts.sql', '2026-11-25 00:00:00'), (8, '0008_drop_users_contribution.sql', '2026-11-25 00:00:00'), (9, '0009_paid_from_household.sql', '2026-11-26 00:00:00');

-- 0009 の後の形で足す行: 貯蓄の資産、収入(入る資産あり)・資金移動(財布 → 貯蓄)、入金の明細データ、在庫の数えの動き、消した id の隙間(入出金 7・レシート 2・在庫の動き 4 を消した)
INSERT INTO assets (id, name, kind, sort_order, created_at, owner_id) VALUES (10, '貯金口座', 'savings', 10, '2026-11-01T00:00:00Z', NULL);
INSERT INTO entries (id, kind, origin, client_request_id, occurred_on, from_asset_id, to_asset_id, amount, store_name, payment_method, receipt_id, fee_row_id, recurring_id, registered_by, created_at, updated_at) VALUES
 (6, 'income', 'person', 'inc-6', '2026-11-25', NULL, 10, 300000, NULL, NULL, NULL, NULL, NULL, 1, '2026-11-25T00:00:00Z', '2026-11-25T00:00:00Z'),
 (8, 'transfer', 'person', 'trf-8', '2026-11-26', (SELECT id FROM assets WHERE kind = 'wallet' AND owner_id = 1), 10, 5000, NULL, NULL, NULL, NULL, NULL, 1, '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z');
INSERT INTO receipts (id, client_request_id, uploaded_by, uploaded_at, first_saved_at, ai_status, ai_attempt, ai_requested_at, ai_result, ai_error_kind, ai_model)
VALUES (3, 'rcpt-3', 2, '2026-11-20T00:00:00Z', NULL, 'read', 2, '2026-11-20T00:01:00Z', '{"storeName":"店"}', NULL, 'model-x');
INSERT INTO receipt_images (id, receipt_id, position, r2_key, byte_size, created_at, stored_at) VALUES
 (1, 1, 1, 'receipts/aaaa.jpg', 1200, '2026-10-12T00:00:00Z', '2026-10-12T00:00:01Z'), (2, 3, 1, 'receipts/bbbb.jpg', 800, '2026-11-20T00:00:00Z', NULL);
INSERT INTO statement_rows (id, import_id, source, row_key, occurred_on, description, direction, amount, fee, billing_month, card_user, payment_type, month_payment_cell, billed_cell, entry_id, entry_origin)
VALUES (6, 1, 'rakuten_card', '["2026-11","2026-10-30","返金","本人","-120",1]', '2026-10-30', '返金', 'in', 120, 0, '2026-11', '本人', '1回払い', '-120', '-120', NULL, NULL);
INSERT INTO stock_moves (id, stock_item_id, kind, delta, counted, moved_by, moved_at) VALUES (3, 1, 'count', 2, 3, 1, '2026-11-01T00:00:00Z'), (5, 1, 'use', -1, NULL, 2, '2026-11-02T00:00:00Z');
