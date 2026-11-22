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
  CHECK (amount IS NOT NULL OR entry_id IS NULL),
  -- 楽天カードの行は請求月・利用者・支払方法を持つ(読む文の行の schema が NULL の無い文字で読む。古い card_charges の NOT NULL を写す)
  CHECK (source <> 'rakuten_card' OR (billing_month IS NOT NULL AND card_user IS NOT NULL AND payment_type IS NOT NULL))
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
