-- Community marketplace submissions wait in a review queue before becoming listings.
CREATE TABLE IF NOT EXISTS marketplace_submissions (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  category TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  default_provider_profile_id TEXT NOT NULL DEFAULT '',
  files_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS marketplace_submissions_status_idx
  ON marketplace_submissions (status);
