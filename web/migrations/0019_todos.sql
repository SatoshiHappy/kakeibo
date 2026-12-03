-- 家族の ToDo(要求.md「家族の ToDo」・見た目.md §6。2026-12-03 利用者の指示と回答)。表を足すだけ
-- id は使い回さない(AUTOINCREMENT = 開いたままの画面が消えた番号で別の ToDo を指さない)。消すのは行を消す(戻せない = 利用者の決定)
CREATE TABLE todos (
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
  -- 通知する時刻(今すぐなら足した時刻)。通知しないなら NULL。送った(時刻が来て判定した)時刻が notified_at
  notify_at TEXT,
  notified_at TEXT,
  CHECK ((done_at IS NULL) = (done_by IS NULL)),
  CHECK (notified_at IS NULL OR notify_at IS NOT NULL)
) STRICT;

-- 通知の宛先(通知する ToDo だけ。ToDo を消すと一緒に消える)
CREATE TABLE todo_recipients (
  todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (todo_id, user_id)
) STRICT;

-- まだ送っていない通知の一番早い時刻を引く(Alarm を掛け直すたびに読む)
CREATE INDEX todos_notify_pending ON todos (notify_at) WHERE notified_at IS NULL;
-- ホームはまだのものと完了から 24 時間のものを読む(完了した行は消さずに増えていくので、全部を読まない)
CREATE INDEX todos_done ON todos (done_at);
