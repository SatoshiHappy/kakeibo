-- 振込のお祝いを出した印(データと照合 §1.27・表 CB。2026-12-03 ユーザー「ひと月に1回しか出ないようにして」「取り消して再度振り込んだにしてもでない」・回答「人ごとに 1 回」)。表を足すだけ
-- その人のその月分を初めて記録したときに 1 行入れ、記録を取り消しても消さない
CREATE TABLE contribution_celebrations (
  user_id INTEGER NOT NULL REFERENCES users(id),
  month TEXT NOT NULL CHECK (date(month || '-01') IS month || '-01'),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, month)
) STRICT;

-- 移行の前に記録した月分は、もう初めての記録を済ませた月(取り消して入れ直しても出さない)
INSERT INTO contribution_celebrations (user_id, month, created_at)
SELECT user_id, month, created_at FROM contribution_payments;
