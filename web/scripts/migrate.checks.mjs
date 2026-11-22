// 比べるスクリプト(migrate.check.mjs)の確かめの一覧: 移行の前(before)と後(after)で同じ行の並びになるはずの問い合わせ。
// 移行を足すたびに、その移行の前後の表の名前で書き直す(今は段 6 の 0004・0005 = 古い支出の表 → 入出金の表)
export const CHECKS = [
  // 名前だけを変えた表・触らない表
  { name: '商品カテゴリ', before: 'SELECT id, name, sort_order, retired_at, kind FROM categories', after: 'SELECT id, name, sort_order, retired_at, kind FROM item_categories' },
  { name: '商品カテゴリの種類', before: 'SELECT code FROM category_kinds', after: 'SELECT code FROM item_category_kinds' },
  { name: '出所', before: 'SELECT code FROM expense_origins', after: 'SELECT code FROM entry_origins' },
  { name: '予算', before: 'SELECT category_id, from_month, amount FROM budgets', after: 'SELECT category_id, from_month, amount FROM budgets' },
  { name: '規則が指す商品カテゴリ', before: 'SELECT role, category_id FROM system_categories', after: 'SELECT role, category_id FROM system_categories' },
  { name: '決済方法', before: 'SELECT * FROM payment_methods', after: 'SELECT * FROM payment_methods' },
  { name: '利用者', before: 'SELECT * FROM users', after: 'SELECT * FROM users' },
  { name: 'レシート', before: 'SELECT * FROM receipts', after: 'SELECT * FROM receipts' },
  { name: 'レシートの画像', before: 'SELECT * FROM receipt_images', after: 'SELECT * FROM receipt_images' },
  { name: '在庫の品物', before: 'SELECT * FROM stock_items', after: 'SELECT * FROM stock_items' },
  { name: '在庫の動き', before: 'SELECT * FROM stock_moves', after: 'SELECT * FROM stock_moves' },
  { name: '通知の宛先', before: 'SELECT * FROM push_subscriptions', after: 'SELECT * FROM push_subscriptions' },
  // 作り直した表(列の名前が変わる。値は登録者のほか同じ)
  {
    name: '支出',
    before: `SELECT id, 'expense' AS kind, origin, client_request_id, spent_on, NULL AS f, NULL AS t, NULL AS a, store_name, payment_method, receipt_id, fee_charge_id, recurring_id,
                    CASE WHEN origin = 'person' THEN registered_by END, created_at, updated_at FROM expenses`,
    after: `SELECT id, kind, origin, client_request_id, occurred_on, from_asset_id, to_asset_id, amount, store_name, payment_method, receipt_id, fee_row_id, recurring_id,
                   registered_by, created_at, updated_at FROM entries`,
  },
  {
    name: '商品',
    before: 'SELECT id, expense_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items',
    after: "SELECT id, entry_id, position, name, category_id, tax_rate, base_amount, amount, stock_item_id, stock_quantity FROM items WHERE entry_kind = 'expense'",
  },
  { name: '値引きと外税', before: 'SELECT id, expense_id, kind, amount, tax_rate FROM expense_adjustments', after: 'SELECT id, entry_id, kind, amount, tax_rate FROM entry_adjustments' },
  {
    name: '明細の取り込み',
    before: 'SELECT id, client_request_id, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing FROM statement_imports',
    after: "SELECT id, client_request_id, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing FROM statement_imports WHERE source = 'rakuten_card'",
  },
  {
    name: '明細データ',
    before: `SELECT id, import_id, json_array(billing_month, used_on, merchant, card_user, amount_cell, ordinal), used_on, merchant, amount, fee, billing_month, card_user, payment_type, expense_id, expense_origin
             FROM card_charges`,
    after: `SELECT id, import_id, row_key, occurred_on, description, amount, fee, billing_month, card_user, payment_type, entry_id, entry_origin
            FROM statement_rows WHERE source = 'rakuten_card' AND direction = 'out'`,
  },
  {
    name: '繰り返し入力',
    before: 'SELECT id, client_request_id, name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at FROM recurring_expenses',
    after: "SELECT id, client_request_id, name, category_id, amount, payment_method, day_of_month, next_on, ended_at, created_by, created_at, updated_at FROM recurring_entries WHERE kind = 'expense'",
  },
  { name: '別の買い物の組', before: 'SELECT card_charge_id, expense_id, expense_origin, rejected_by, rejected_at FROM match_rejections', after: 'SELECT statement_row_id, entry_id, entry_origin, rejected_by, rejected_at FROM match_rejections' },
  { name: '明細に無いの確認', before: 'SELECT expense_id, expense_origin, acked_by, acked_at FROM no_statement_acks', after: 'SELECT entry_id, entry_origin, acked_by, acked_at FROM no_statement_acks' },
  { name: '差ありのこのまま', before: 'SELECT expense_id, expense_origin, accepted_diff, acked_by, acked_at FROM diff_acks', after: 'SELECT entry_id, entry_origin, accepted_diff, acked_by, acked_at FROM diff_acks' },
  // 導く値(データと照合 §1.0)
  {
    name: '支出の額・紐づけの数・差',
    before: `SELECT e.id, (SELECT SUM(amount) FROM items WHERE expense_id = e.id), (SELECT COUNT(*) FROM card_charges WHERE expense_id = e.id),
                    (SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) - (SELECT SUM(amount) FROM items WHERE expense_id = e.id) FROM expenses e`,
    after: `SELECT e.id, (SELECT SUM(amount) FROM items WHERE entry_id = e.id), (SELECT COUNT(*) FROM statement_rows WHERE entry_id = e.id),
                   (SELECT SUM(amount) FROM statement_rows WHERE entry_id = e.id) - (SELECT SUM(amount) FROM items WHERE entry_id = e.id) FROM entries e`,
  },
  {
    name: '在庫の数',
    before: 'SELECT s.id, COALESCE((SELECT SUM(stock_quantity) FROM items WHERE stock_item_id = s.id), 0) + COALESCE((SELECT SUM(delta) FROM stock_moves WHERE stock_item_id = s.id), 0) FROM stock_items s',
    after: 'SELECT s.id, COALESCE((SELECT SUM(stock_quantity) FROM items WHERE stock_item_id = s.id), 0) + COALESCE((SELECT SUM(delta) FROM stock_moves WHERE stock_item_id = s.id), 0) FROM stock_items s',
  },
  {
    name: '月ごと・商品カテゴリごとの額',
    before: 'SELECT substr(e.spent_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN expenses e ON e.id = i.expense_id GROUP BY 1, 2',
    after: 'SELECT substr(e.occurred_on, 1, 7), i.category_id, SUM(i.amount) FROM items i JOIN entries e ON e.id = i.entry_id GROUP BY 1, 2',
  },
  // 規則のトリガー(名前は同じで、作り直した表を指す)
  {
    name: 'トリガー',
    before: "SELECT name FROM sqlite_master WHERE type = 'trigger'",
    after: "SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql NOT LIKE '%recurring_expenses%' AND sql NOT LIKE '%ON categories%'",
  },
]
