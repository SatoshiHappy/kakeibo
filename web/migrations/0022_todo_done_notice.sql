-- ToDo の通知を「足すときに選んだ人へ、完了したときに送る」に変える(2026-12-05 利用者「todo完了時通知する機能を追加して」「作成時の通知機能は削除していい」
-- → 問いの回答: 宛先 =「足すときに選んだ人」・前の記録は「全部消す」)。
-- 消すのは: 作成時の通知の時刻の 2 列(todos.notify_at・notified_at)と、その宛先の行(todo_recipients の全部の行 = 頼まれた側で、新しい意味の「完了したら知らせる人」と違う)。
-- todos は子(todo_recipients)を持つので、子を先に落として葉にしてから作り直し(データと照合 §1.1)、子を同じ形で作り直す(中身は空)。
-- todos の行の id と残す列の値は全部保つ。番号の続き(sqlite_sequence)も保つ(消した ToDo の番号を使い回さない)。確かめは scripts/lib/migrate-checks.ts

-- 1. 宛先の表を落とす(行は全部消える)
DROP TABLE todo_recipients;

-- 2. todos を作り直す(通知の 2 列とその CHECK・索引を外す。列の並びは残す列の前の並びのまま)
CREATE TABLE todos_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  -- カテゴリの値は shared/todos.ts の TODO_CATEGORIES と同じ
  category TEXT NOT NULL CHECK (category IN ('shop', 'paper', 'chore', 'out', 'other')),
  due_on TEXT CHECK (due_on IS NULL OR date(due_on) IS due_on),
  priority INTEGER NOT NULL CHECK (priority IN (0, 1)),
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  done_at TEXT,
  done_by INTEGER REFERENCES users(id),
  -- 空は NULL(画面と口が空の字を NULL にする)
  memo TEXT CHECK (memo IS NULL OR length(memo) BETWEEN 1 AND 1000),
  CHECK ((done_at IS NULL) = (done_by IS NULL))
) STRICT;
INSERT INTO todos_new (id, title, category, due_on, priority, created_at, created_by, updated_at, done_at, done_by, memo)
SELECT id, title, category, due_on, priority, created_at, created_by, updated_at, done_at, done_by, memo FROM todos;
-- 番号の続きを写す(行の最大より大きいことがある = 消した ToDo。行が無くても続きはありうる。一度も足していなければ続きの行は無いまま)
UPDATE sqlite_sequence SET seq = max(seq, (SELECT seq FROM sqlite_sequence WHERE name = 'todos')) WHERE name = 'todos_new' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'todos');
INSERT INTO sqlite_sequence (name, seq) SELECT 'todos_new', seq FROM sqlite_sequence WHERE name = 'todos' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'todos_new');
-- 行の無い INSERT … SELECT も続きの行(0)を作るので、前に続きの行が無ければ外す
DELETE FROM sqlite_sequence WHERE name = 'todos_new' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'todos');
DROP TABLE todos;
ALTER TABLE todos_new RENAME TO todos;
-- ホームはまだのものと完了から 24 時間のものを読む(完了した行は消さずに増えていくので、全部を読まない)
CREATE INDEX todos_done ON todos (done_at);

-- 3. 完了したら知らせる人(通知する ToDo だけ。ToDo を消すと一緒に消える。足すときだけ決める)
CREATE TABLE todo_recipients (
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (todo_id, user_id)
) STRICT;
