-- 支払元・立て替え・振込の記録(2026-11-25)。正本: docs/設計/データと照合.md §1.2・§1.5・§1.17・§1.18・§1.19・表 PF・表 TR・表 TD
-- 足すだけの移行(表・列・索引・値・トリガーを足す。既存の支出・繰り返し入力の行は書き換えない)

-- §1.2 負担額(NULL = 振込の対象でない)
ALTER TABLE users ADD COLUMN contribution INTEGER CHECK (contribution IS NULL OR contribution >= 0);

-- §1.18 名義と人の財布(1 人に 1 つ)
ALTER TABLE assets ADD COLUMN owner_id INTEGER REFERENCES users(id);
CREATE UNIQUE INDEX assets_wallet_owner ON assets(owner_id) WHERE kind = 'wallet' AND owner_id IS NOT NULL;

INSERT INTO assets (name, kind, sort_order, created_at, owner_id)
SELECT display_name || 'の財布', 'wallet', id, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), id FROM users;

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
