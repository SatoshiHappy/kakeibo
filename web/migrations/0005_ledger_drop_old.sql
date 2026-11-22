-- 段 6: 古い台帳の表を落とす(作り直しの 2 つ目。0004 で写した後)。正本: docs/設計/データと照合.md §1.1 の「子を持つ表を作り直すとき」
-- 子から落とす(子を落としても親の行は動かない)。expenses と card_charges は互いを指す輪なので、外部キーの確かめを COMMIT まで延ばして両方を落とす
PRAGMA defer_foreign_keys = true;

DROP TABLE match_rejections_old;
DROP TABLE no_statement_acks_old;
DROP TABLE diff_acks_old;
DROP TABLE items_old;
DROP TABLE expense_adjustments;
DROP TABLE card_charges;
DROP TABLE expenses;
DROP TABLE recurring_expenses;
DROP TABLE statement_imports_old;
