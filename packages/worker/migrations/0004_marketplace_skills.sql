-- Skill installs track which agent received a marketplace skill pack.
CREATE TABLE IF NOT EXISTS agent_skills (
  agent_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, listing_id)
);

CREATE INDEX IF NOT EXISTS agent_skills_agent_idx ON agent_skills (agent_id);
