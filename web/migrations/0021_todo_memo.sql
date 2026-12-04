-- ToDo の詳細(2026-12-04 利用者「todoに詳細を書く欄追加して」→ モック承認「詳細は通常入力しないので1番下でいいかな」)。列を足すだけ
-- 空は NULL(画面と口が空の字を NULL にする)
ALTER TABLE todos ADD COLUMN memo TEXT CHECK (memo IS NULL OR length(memo) BETWEEN 1 AND 1000);
