-- 特別費の精算済み(データと照合 §1.25・表 TS。2026-11-27 ユーザー指示「特別費に精算日とか精算済みもたせるほうがよい」)。表を足すだけ
-- 振込の外で精算した特別費 1 件ずつの印。ふだんの精算は振込の記録(contribution_payments.extras_total)で行い、ここには入れない
CREATE TABLE extra_settlements (
  entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  settled_on TEXT NOT NULL CHECK (date(settled_on) IS settled_on),
  created_at TEXT NOT NULL
) STRICT;
