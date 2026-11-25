-- 選べない決済方法(クレジット・電子マネー・現金・口座振替など)の支出と繰り返し入力を、家計の支払元へ寄せる
-- (2026-11-26 ユーザー指示「既存の明細は基本家計から出したことにして良い」。人の財布から出たものはユーザーが先に財布へ直した)。
-- カードと合う決済方法(明細と突き合わせる)は楽天カード、ほかはその他の家計(突き合わせの扱いを変えない)。版(updated_at)は進めない(人の直しではない)
UPDATE entries
SET payment_method = CASE WHEN (SELECT card_compatible FROM payment_methods WHERE code = entries.payment_method) = 1 THEN 'rakuten_card' ELSE 'household_other' END
WHERE kind = 'expense' AND payment_method IN (SELECT code FROM payment_methods WHERE selectable = 0);

UPDATE recurring_entries
SET payment_method = CASE WHEN (SELECT card_compatible FROM payment_methods WHERE code = recurring_entries.payment_method) = 1 THEN 'rakuten_card' ELSE 'household_other' END
WHERE payment_method IN (SELECT code FROM payment_methods WHERE selectable = 0);
