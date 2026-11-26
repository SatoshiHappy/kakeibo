-- データと照合 §1.19・表 TX: 振込の記録に、記録したときのその人の特別費の上乗せの和を足す(2026-11-26 ユーザー回答「次の振り込み額に乗せるべき」)。列を足すだけ。
-- 前の記録は 0(上乗せが無かった)として読むので、その後の特別費は全部次の振込に入る(同日 ユーザー回答「まだ引き落とされていない分から」)
ALTER TABLE contribution_payments ADD COLUMN extras_total INTEGER NOT NULL DEFAULT 0;
