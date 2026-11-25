-- 消した記録の id を次の記録に使い回さない(作り直しの 1 つ目。古い表を落とすのは 0011)。2026-11-26 ユーザーの決定「表を作り直す」。
-- 消す記録(入出金・レシート・在庫の動き)の id を AUTOINCREMENT にする(INTEGER PRIMARY KEY だけだと、いちばん大きい id を消すと次の行がその id になり、
-- 開いたままの画面・端末の下書き・AI の読みの書き戻しが、消した記録のつもりで新しい記録を指しうる)。正本: docs/設計/データと照合.md §1.1 の「id の使い回し」
-- 手順は §1.1 の「子を持つ表を作り直すとき」: 入出金とレシートは子を持つので、子の表も全部作り直す(D1 は外部キーの検査を切れず、親を落とすと子の行も消えるため)。
-- 行の id・時刻は全部保つ。写す順は外部キーの向きによらない(下の PRAGMA で確かめを COMMIT まで延ばす。入出金と明細データは互いを指す輪)
PRAGMA defer_foreign_keys = true;

-- 作り直す表を指すトリガー(古い表に付いていくので、先に落として新しい表に作り直す)
DROP TRIGGER entries_wallet_asset_on_insert;
DROP TRIGGER entries_wallet_asset_on_update;
DROP TRIGGER entries_wallet_without_statement;
DROP TRIGGER statement_rows_not_to_wallet_on_insert;
DROP TRIGGER statement_rows_not_to_wallet_on_update;

-- 名前を保って作り直す表は、古い方を _old へ移す(子の外部キーは _old を指すようになる)。索引は _old に付いていくので、同じ名前で作る分を落とす
ALTER TABLE receipts RENAME TO receipts_old;
ALTER TABLE receipt_images RENAME TO receipt_images_old;
ALTER TABLE entries RENAME TO entries_old;
ALTER TABLE statement_rows RENAME TO statement_rows_old;
ALTER TABLE items RENAME TO items_old;
ALTER TABLE entry_adjustments RENAME TO entry_adjustments_old;
ALTER TABLE match_rejections RENAME TO match_rejections_old;
ALTER TABLE no_statement_acks RENAME TO no_statement_acks_old;
ALTER TABLE diff_acks RENAME TO diff_acks_old;
ALTER TABLE stock_moves RENAME TO stock_moves_old;
DROP INDEX entries_client_request_id;
DROP INDEX entries_receipt_id;
DROP INDEX entries_fee_row_id;
DROP INDEX entries_occurred_on;
DROP INDEX entries_recurring_id;
DROP INDEX statement_rows_key;
DROP INDEX statement_rows_one_row_per_statement_purchase;
DROP INDEX statement_rows_occurred_on;
DROP INDEX statement_rows_entry_id;
DROP INDEX statement_rows_billing_month;
DROP INDEX items_category_id;
DROP INDEX items_stock_item_id;
DROP INDEX entry_adjustments_entry_id;
DROP INDEX match_rejections_entry_id;
DROP INDEX stock_moves_item_kind_moved_at;

-- §1.7 レシート(id を使い回さない。送信の ID の一意は名前の付いた索引 = §1.1 の「一意の制約を表の定義に書いた子を持つ表」)
CREATE TABLE receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_request_id TEXT NOT NULL,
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
CREATE UNIQUE INDEX receipts_client_request_id ON receipts(client_request_id);

-- §1.7 レシートの画像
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

-- §1.6 入出金(id を使い回さない。子の外部キーが指す組の一意は表の定義に置く = 索引を落とすと子の書き込みが foreign key mismatch で失敗する。§1.1)
CREATE TABLE entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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

-- §1.9 明細データ(行を消さないので id は使い回されない。入出金の子なので作り直す)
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

-- §1.6 商品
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

-- §1.6 値引きと外税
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

-- §1.10〜§1.12 別の買い物の組・明細未検出の確認・金額不一致の「このまま」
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

-- §1.15 在庫の動き(id を使い回さない。「使った」の取り消しが id で指す)
CREATE TABLE stock_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id),
  kind TEXT NOT NULL CHECK (kind IN ('use', 'count')),
  delta INTEGER NOT NULL,
  counted INTEGER CHECK ((kind = 'use' AND delta = -1 AND counted IS NULL)
    OR (kind = 'count' AND counted IS NOT NULL AND counted >= 0)),
  moved_by INTEGER NOT NULL REFERENCES users(id),
  moved_at TEXT NOT NULL
) STRICT;
CREATE INDEX stock_moves_item_kind_moved_at ON stock_moves(stock_item_id, kind, moved_at);

-- 写す(列の並びは同じ。トリガーはまだ無いので、写す行に規則のトリガーは効かない = 元の表で効いていた行だけ)
INSERT INTO receipts SELECT * FROM receipts_old;
INSERT INTO receipt_images SELECT * FROM receipt_images_old;
INSERT INTO entries SELECT * FROM entries_old;
INSERT INTO statement_rows SELECT * FROM statement_rows_old;
INSERT INTO items SELECT * FROM items_old;
INSERT INTO entry_adjustments SELECT * FROM entry_adjustments_old;
INSERT INTO match_rejections SELECT * FROM match_rejections_old;
INSERT INTO no_statement_acks SELECT * FROM no_statement_acks_old;
INSERT INTO diff_acks SELECT * FROM diff_acks_old;
INSERT INTO stock_moves SELECT * FROM stock_moves_old;

-- 作り直す前に消した id も使い回さない: 次の id を今の最大 + 1000000 から始める(使い回されうるのは、最大の上で消した記録の id だけ。
-- 消した行は残らないので何件あったかは確かめられないが、家族の記録で最大の上に 100 万件を消したことは起きない。id は 2^63 まで使える)。行が無い表も同じ
INSERT INTO sqlite_sequence (name, seq) SELECT 'receipts', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'receipts');
INSERT INTO sqlite_sequence (name, seq) SELECT 'entries', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'entries');
INSERT INTO sqlite_sequence (name, seq) SELECT 'stock_moves', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'stock_moves');
UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM receipts), 0) + 1000000 WHERE name = 'receipts';
UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM entries), 0) + 1000000 WHERE name = 'entries';
UPDATE sqlite_sequence SET seq = COALESCE((SELECT MAX(id) FROM stock_moves), 0) + 1000000 WHERE name = 'stock_moves';

-- 規則のトリガー(本文は 0006 と同じ。作り直した表に付ける)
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

CREATE TRIGGER entries_wallet_without_statement
BEFORE UPDATE OF payment_method ON entries
WHEN NEW.payment_method IS 'wallet' AND EXISTS (SELECT 1 FROM statement_rows WHERE entry_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;

CREATE TRIGGER statement_rows_not_to_wallet_on_insert
BEFORE INSERT ON statement_rows
WHEN NEW.entry_id IS NOT NULL AND (SELECT payment_method FROM entries WHERE id = NEW.entry_id) IS 'wallet'
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;

CREATE TRIGGER statement_rows_not_to_wallet_on_update
BEFORE UPDATE OF entry_id ON statement_rows
WHEN NEW.entry_id IS NOT NULL AND (SELECT payment_method FROM entries WHERE id = NEW.entry_id) IS 'wallet'
BEGIN SELECT RAISE(ABORT, 'wallet_with_statement'); END;
