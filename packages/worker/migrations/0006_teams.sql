-- Per-team SessionHub tunnels. One active runner per team joins with join_token.
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  join_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS teams_join_token_idx ON teams (join_token);

INSERT OR IGNORE INTO teams (id, label, join_token, created_at)
VALUES ('global', 'Global', '', '2026-01-01T00:00:00.000Z');
