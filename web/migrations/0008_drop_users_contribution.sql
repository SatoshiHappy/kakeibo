-- 負担額の 1 つの値の列を消す(履歴 contribution_amounts へ 0007 で写した。データと照合 §1.2。2026-11-26 ユーザー回答「消す」)。
-- 0007 の版の Worker(d1e38c5a)を出し、両方の D1 で users.contribution と履歴の最新の行が合うのを確かめた後に当てた(2026-11-26)
ALTER TABLE users DROP COLUMN contribution;
