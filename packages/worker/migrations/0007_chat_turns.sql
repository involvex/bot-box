-- Persisted chat turns per sessionId (not inter-agent `messages`).
CREATE TABLE IF NOT EXISTS chat_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  team_id TEXT NOT NULL DEFAULT 'global',
  role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  seq INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS chat_turns_session_seq_idx
  ON chat_turns (session_id, seq);
