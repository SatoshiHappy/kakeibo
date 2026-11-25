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
       COALESCE((SELECT MIN(p.month) FROM contribution_payments p WHERE p.user_id = u.id), strftime('%Y-%m', 'now', '+9 hours')),
       u.contribution
FROM users u WHERE u.contribution IS NOT NULL;
