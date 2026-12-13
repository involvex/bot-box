-- Plugin listings store file payloads in files_json; agent rows keep instructions.
ALTER TABLE marketplace_listings ADD COLUMN files_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS agent_plugins (
  agent_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, listing_id)
);

CREATE INDEX IF NOT EXISTS agent_plugins_agent_idx ON agent_plugins (agent_id);
