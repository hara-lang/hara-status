CREATE TABLE IF NOT EXISTS repositories (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL UNIQUE,
  is_private INTEGER NOT NULL,
  default_branch TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_status (
  repository_id INTEGER NOT NULL,
  workflow_id INTEGER NOT NULL,
  workflow_name TEXT NOT NULL,
  state TEXT NOT NULL,
  conclusion TEXT,
  run_id INTEGER,
  run_url TEXT,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repository_id, workflow_id),
  FOREIGN KEY (repository_id) REFERENCES repositories(id)
);

CREATE TABLE IF NOT EXISTS status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER NOT NULL,
  workflow_id INTEGER NOT NULL,
  state TEXT NOT NULL,
  conclusion TEXT,
  observed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS status_history_observed_at ON status_history(observed_at);
