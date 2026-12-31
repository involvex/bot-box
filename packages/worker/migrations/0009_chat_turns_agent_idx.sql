-- Speed list-by-agent session queries used by GET /v1/sessions.
CREATE INDEX IF NOT EXISTS chat_turns_agent_session_idx
  ON chat_turns (agent_id, session_id);
