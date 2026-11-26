-- 口座の内訳を残高を入れたときに固めて残す(データと照合 §1.24・表 AD。2026-11-27 要求「月末に 1 回入れて固める」)。表を足すだけ
CREATE TABLE account_snapshots (
  balance_id INTEGER PRIMARY KEY REFERENCES asset_balances(id),
  wedding INTEGER NOT NULL,
  fixed INTEGER NOT NULL,
  card_unbilled INTEGER NOT NULL,
  receivable INTEGER NOT NULL,
  reserved INTEGER NOT NULL,
  budget_rest INTEGER NOT NULL CHECK (budget_rest >= 0)
) STRICT;
