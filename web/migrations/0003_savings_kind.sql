-- 費目の種類「貯蓄から」(docs/設計/データと照合.md 表 M の M4・表 Z)。参照の表に値を足すだけ(§1.3)
INSERT INTO category_kinds (code) VALUES ('savings');

-- 初めから入れる費目「貯蓄から」。同じ名前の費目が既にあれば足さない(名前は UNIQUE)
INSERT INTO categories (name, sort_order, kind)
SELECT '貯蓄から', COALESCE(MAX(sort_order), 0) + 1, 'savings' FROM categories
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE name = '貯蓄から');
