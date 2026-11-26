-- データと照合 §1.21・表 EH: 消した・直した支出の前の内容を残す(2026-11-26 ユーザー回答「残して、戻すのは Claude に頼む」)。テーブルを足すだけ
CREATE TABLE entry_history_actions (code TEXT PRIMARY KEY) STRICT;
INSERT INTO entry_history_actions (code) VALUES ('delete'), ('update'), ('set_item_category');
CREATE TABLE entry_history_vias (code TEXT PRIMARY KEY) STRICT;
INSERT INTO entry_history_vias (code) VALUES ('screen'), ('mcp'), ('system');

CREATE TABLE entry_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL,
  action TEXT NOT NULL REFERENCES entry_history_actions(code),
  via TEXT NOT NULL REFERENCES entry_history_vias(code),
  done_by INTEGER REFERENCES users(id),
  done_at TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  -- 自動の突き合わせ(system)だけがした人を持たない
  CHECK ((via = 'system') = (done_by IS NULL))
) STRICT;
CREATE INDEX entry_history_entry_id ON entry_history(entry_id);
