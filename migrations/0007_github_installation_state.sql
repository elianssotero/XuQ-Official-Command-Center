PRAGMA foreign_keys = ON;

-- One-time, owner-bound browser state for GitHub App installation callbacks.
-- Only a SHA-256 digest is persisted; the raw state is returned once to the
-- authenticated owner and then sent to GitHub as an opaque callback value.
CREATE TABLE IF NOT EXISTS github_installation_states (
  state_hash TEXT PRIMARY KEY CHECK(length(state_hash) = 64),
  owner_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_github_installation_states_expiry
  ON github_installation_states(expires_at, consumed_at);

CREATE TRIGGER IF NOT EXISTS github_installation_states_immutable
BEFORE UPDATE OF state_hash, owner_id, expires_at, created_at ON github_installation_states
BEGIN
  SELECT RAISE(ABORT, 'GitHub installation state identity is immutable');
END;

