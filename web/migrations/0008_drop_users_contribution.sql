-- 負担額の 1 つの値の列を消す(履歴 contribution_amounts へ 0007 で写した。データと照合 §1.2。2026-11-26 ユーザー回答「消す」)。
-- 0007 の版の Worker を出した後に当てる(前の版はこの列を読む)
ALTER TABLE users DROP COLUMN contribution;
