-- Scope approval-queue rows to a team tunnel (default global).
ALTER TABLE tasks ADD COLUMN team_id TEXT NOT NULL DEFAULT 'global';

CREATE INDEX IF NOT EXISTS tasks_team_status_idx
  ON tasks (team_id, status, created_at);
