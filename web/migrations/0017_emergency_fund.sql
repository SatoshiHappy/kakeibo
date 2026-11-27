-- もしもの時のお金(データと照合 §1.26・表 AB。2026-11-27 ユーザー回答「額を決めて先に引く」「1 つの額を入れる」)。表と列を足すだけ
CREATE TABLE emergency_fund (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  updated_at TEXT NOT NULL
) STRICT;
-- 残高を入れたときのもしもの時のお金(移行の前に固めた内訳は 0)
ALTER TABLE account_snapshots ADD COLUMN emergency INTEGER NOT NULL DEFAULT 0 CHECK (emergency >= 0);
