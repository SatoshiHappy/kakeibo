-- データと照合 §1.22・§1.3・表 M・表 AB: 口座の内訳(2026-11-26 ユーザー指示・回答。経緯: docs/work/2026112604_口座の内訳/)。テーブル・列・値を足すだけ

-- 結婚資金の月の額の履歴(世帯で 1 つ。負担額 §1.20 と同じ形。NULL は「この月から積み立てない」)
CREATE TABLE wedding_fund_amounts (
  from_month TEXT PRIMARY KEY CHECK (date(from_month || '-01') IS from_month || '-01'),
  amount INTEGER CHECK (amount IS NULL OR amount >= 0)
) STRICT;

-- 予算の残りを次の月へ持ち越し、取り置きに数える商品カテゴリ(ユーザー回答「繰り越す」「選んだ費目だけ」)
ALTER TABLE item_categories ADD COLUMN carries_over INTEGER NOT NULL DEFAULT 0 CHECK (carries_over IN (0, 1));

-- 種類「結婚資金から」(結婚の支出を結婚資金から引く。AI 決定)
INSERT INTO item_category_kinds (code) VALUES ('wedding');

-- 家計の口座(世帯の名義の財布。家族は楽天銀行)。口座の内訳の残高はこの資産の残高の更新から出す
INSERT INTO assets (name, kind, sort_order, created_at, owner_id)
VALUES ('家計の口座', 'wallet', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM assets), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), NULL);

-- 家計の口座は 1 つ(名義が世帯の財布 = 家計の口座。口座の内訳はこの資産を指す)
CREATE UNIQUE INDEX assets_household_account ON assets(kind) WHERE kind = 'wallet' AND owner_id IS NULL;

-- 決済方法ごとの、家計の口座からお金が出る形(表 AB): card = 利用月の翌月 27 日にカードの引き落としで出る・bank = その日に口座から出る・NULL = 口座から出ない(人の財布・前の決済方法)
ALTER TABLE payment_methods ADD COLUMN account_flow TEXT CHECK (account_flow IS NULL OR account_flow IN ('card', 'bank'));
UPDATE payment_methods SET account_flow = 'card' WHERE code = 'rakuten_card';
UPDATE payment_methods SET account_flow = 'bank' WHERE code = 'household_other';

-- 残高の更新(用語集。要求「置き場の実際の残高は、入れたいときだけ記録する」「楽天銀行の残高は、思い立ったときに手で入れる」)。
-- 消さず、資産ごとに最も新しい日(同じ日なら後に入れた行)を使う
CREATE TABLE asset_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL REFERENCES assets(id),
  recorded_on TEXT NOT NULL CHECK (date(recorded_on) IS recorded_on),
  amount INTEGER NOT NULL,
  registered_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX asset_balances_asset ON asset_balances(asset_id, recorded_on);
